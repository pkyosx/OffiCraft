package main

import (
	"database/sql"
	"errors"
)

// McpPermissions is what the owner turned on for one connection. Every call
// reads it again, so a change counts from the next one.
type McpPermissions struct {
	Send, ReadMessages, ReadCards bool
}

// McpConnection is one AI tool the owner allowed (api_mcp_inlet.go).
type McpConnection struct {
	ID         string
	ClientHash string
	ClientName string
	McpPermissions
	// AccessSecret signs this connection's access tokens; it is on no wire.
	AccessSecret string
	RefreshHash  string
	CreatedTS    float64
	LastUsedTS   float64
}

const mcpConnectionColumns = `id, client_hash, client_name, can_send, can_read_messages, can_read_cards, access_secret, refresh_hash, created_ts, last_used_ts`

func scanMcpConnection(row interface{ Scan(...any) error }) (*McpConnection, error) {
	var c McpConnection
	err := row.Scan(&c.ID, &c.ClientHash, &c.ClientName, &c.Send, &c.ReadMessages, &c.ReadCards, &c.AccessSecret, &c.RefreshHash, &c.CreatedTS, &c.LastUsedTS)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (d *DAL) GetMcpConnection(id string) (*McpConnection, error) {
	return scanMcpConnection(d.rdb.QueryRow(`SELECT `+mcpConnectionColumns+` FROM ai_tool_connection WHERE id = ?`, id))
}

func (d *DAL) ListMcpConnections() ([]McpConnection, error) {
	rows, err := d.rdb.Query(`SELECT ` + mcpConnectionColumns + ` FROM ai_tool_connection ORDER BY created_ts, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []McpConnection
	for rows.Next() {
		c, err := scanMcpConnection(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

func (d *DAL) InsertMcpConnection(c McpConnection, memberIDs []string) error {
	return d.inTx(func(tx *writeTx) error {
		if _, err := tx.Exec(`INSERT INTO ai_tool_connection (`+mcpConnectionColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			c.ID, c.ClientHash, c.ClientName, c.Send, c.ReadMessages, c.ReadCards, c.AccessSecret, c.RefreshHash, c.CreatedTS, c.LastUsedTS); err != nil {
			return err
		}
		return putMcpConnectionMembersOn(tx, c.ID, memberIDs)
	})
}

func putMcpConnectionMembersOn(tx *writeTx, connectionID string, memberIDs []string) error {
	for _, id := range memberIDs {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ai_tool_connection_member (connection_id, member_id)
			SELECT ?, id FROM member WHERE id = ? AND roster_status != 'removed'`, connectionID, id); err != nil {
			return err
		}
	}
	return nil
}

// UpdateMcpConnection answers false when the connection is gone. A nil
// memberIDs keeps the members.
func (d *DAL) UpdateMcpConnection(id string, p McpPermissions, memberIDs *[]string) (found bool, err error) {
	err = d.inTx(func(tx *writeTx) error {
		found, err = mcpRowHit(tx.Exec(`UPDATE ai_tool_connection SET can_send = ?, can_read_messages = ?, can_read_cards = ? WHERE id = ?`,
			p.Send, p.ReadMessages, p.ReadCards, id))
		if err != nil || !found || memberIDs == nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM ai_tool_connection_member WHERE connection_id = ?`, id); err != nil {
			return err
		}
		return putMcpConnectionMembersOn(tx, id, *memberIDs)
	})
	return found, err
}

// McpConnectionMembers are the members the owner chose for this tool.
func (d *DAL) McpConnectionMembers(connectionID string) ([]Member, error) {
	return mcpConnectionMembersOn(d.rdb, connectionID)
}

func mcpConnectionMembersOn(q sqlQuerier, connectionID string) ([]Member, error) {
	all, err := listMembersOn(q)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(`SELECT member_id FROM ai_tool_connection_member WHERE connection_id = ?`, connectionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	chosen := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		chosen[id] = true
	}
	var out []Member
	for _, m := range all {
		if chosen[m.ID] {
			out = append(out, m)
		}
	}
	return out, rows.Err()
}

// McpConnectionOfRefresh is the connection that takes the refresh token
// givenHash, or nil. The token replaced last is still taken when that was after
// graceSince.
func (d *DAL) McpConnectionOfRefresh(clientHash, givenHash string, graceSince float64) (*McpConnection, error) {
	return scanMcpConnection(d.rdb.QueryRow(
		`SELECT `+mcpConnectionColumns+` FROM ai_tool_connection WHERE client_hash = ?
		  AND (refresh_hash = ? OR (prev_refresh_hash = ? AND rotated_ts > ?))`,
		clientHash, givenHash, givenHash, graceSince))
}

// RotateMcpRefresh changes nothing when givenHash was already replaced, so a
// repeat does not restart its grace time.
func (d *DAL) RotateMcpRefresh(id, givenHash, nextHash string, now float64) error {
	_, err := d.wdb.Exec(`UPDATE ai_tool_connection SET refresh_hash = ?, prev_refresh_hash = ?, rotated_ts = ?
		WHERE id = ? AND refresh_hash = ?`, nextHash, givenHash, now, id, givenHash)
	return err
}

// touchMcpConnectionOn answers false when the connection is gone or may not
// send to that member.
func touchMcpConnectionOn(ex sqlExecer, id, memberID string, ts float64) (bool, error) {
	return mcpRowHit(ex.Exec(`UPDATE ai_tool_connection SET last_used_ts = ? WHERE id = ? AND can_send = 1
		AND EXISTS (SELECT 1 FROM ai_tool_connection_member WHERE connection_id = ? AND member_id = ?)`, ts, id, id, memberID))
}

// DeleteMcpConnection answers false when there was none.
func (d *DAL) DeleteMcpConnection(id string) (bool, error) {
	return mcpRowHit(d.wdb.Exec(`DELETE FROM ai_tool_connection WHERE id = ?`, id))
}

func mcpRowHit(res sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// ListChatToOwnerAfter are the messages one member sent the owner after a
// message, oldest first; afterTS 0 with afterID "" is all of them. limit keeps
// the newest.
func (d *DAL) ListChatToOwnerAfter(memberID string, afterTS float64, afterID string, limit int) ([]ChatMessage, error) {
	return d.queryChats(`SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message
		WHERE sender = ? AND recipient = ? AND deleted_ts = 0 AND (ts, id) > (?, ?) ORDER BY ts DESC, id DESC LIMIT ?`,
		[]any{memberID, wireOwnerID, afterTS, afterID, limit}, true)
}
