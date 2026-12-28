package main

import (
	"database/sql"
	"errors"
)

// McpPermissions is what the owner turned on for one connection. Every call
// reads it again, so a change counts from the next one.
type McpPermissions struct {
	Read, Write bool
}

// McpConnection is one AI tool the owner allowed (api_mcp_inlet.go).
type McpConnection struct {
	ID         string
	ClientHash string
	ClientName string
	McpPermissions
	// Both cover whoever is on the roster at the moment of the call. While
	// AllMembers is on, AllOutsource and the picked staff stay stored but do not count.
	AllMembers, AllOutsource bool
	// AccessSecret signs this connection's access tokens; it is on no wire.
	AccessSecret string
	RefreshHash  string
	CreatedTS    float64
	LastUsedTS   float64
}

const mcpConnectionColumns = `id, client_hash, client_name, can_read, can_write, all_members, all_outsource, access_secret, refresh_hash, created_ts, last_used_ts`

func scanMcpConnection(row interface{ Scan(...any) error }) (*McpConnection, error) {
	var c McpConnection
	err := row.Scan(&c.ID, &c.ClientHash, &c.ClientName, &c.Read, &c.Write, &c.AllMembers, &c.AllOutsource, &c.AccessSecret, &c.RefreshHash, &c.CreatedTS, &c.LastUsedTS)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (d *DAL) GetMcpConnection(id string) (*McpConnection, error) {
	return getMcpConnectionOn(d.rdb, id)
}

func getMcpConnectionOn(q sqlRowQuerier, id string) (*McpConnection, error) {
	return scanMcpConnection(q.QueryRow(`SELECT `+mcpConnectionColumns+` FROM ai_tool_connection WHERE id = ?`, id))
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

func (d *DAL) InsertMcpConnection(c McpConnection) error {
	_, err := d.wdb.Exec(`INSERT INTO ai_tool_connection (`+mcpConnectionColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		c.ID, c.ClientHash, c.ClientName, c.Read, c.Write, c.AllMembers, c.AllOutsource, c.AccessSecret, c.RefreshHash, c.CreatedTS, c.LastUsedTS)
	return err
}

// McpConnectionChange is what the owner changes; nil keeps what is stored.
type McpConnectionChange struct {
	ClientName                            *string
	Read, Write, AllMembers, AllOutsource *bool
	PickedStaff                           *[]string
}

// UpdateMcpConnection answers nil when the connection is gone.
func (d *DAL) UpdateMcpConnection(id string, change McpConnectionChange) (saved *McpConnection, err error) {
	err = d.inTx(func(tx *writeTx) error {
		c, err := getMcpConnectionOn(tx, id)
		if err != nil || c == nil {
			return err
		}
		for to, from := range map[*bool]*bool{&c.Read: change.Read, &c.Write: change.Write,
			&c.AllMembers: change.AllMembers, &c.AllOutsource: change.AllOutsource} {
			if from != nil {
				*to = *from
			}
		}
		if change.ClientName != nil {
			c.ClientName = *change.ClientName
		}
		if _, err := tx.Exec(`UPDATE ai_tool_connection SET client_name = ?, can_read = ?, can_write = ?, all_members = ?, all_outsource = ? WHERE id = ?`,
			c.ClientName, c.Read, c.Write, c.AllMembers, c.AllOutsource, id); err != nil {
			return err
		}
		if change.PickedStaff != nil {
			if _, err := tx.Exec(`DELETE FROM ai_tool_connection_member WHERE connection_id = ?`, id); err != nil {
				return err
			}
			for _, member := range *change.PickedStaff {
				if _, err := tx.Exec(`INSERT OR IGNORE INTO ai_tool_connection_member (connection_id, member_id)
					SELECT ?, id FROM member WHERE id = ? AND roster_status != 'removed'`, id, member); err != nil {
					return err
				}
			}
		}
		saved = c
		return nil
	})
	return saved, err
}

// McpPickedStaff are the members the owner picked one by one.
func (d *DAL) McpPickedStaff(connectionID string) ([]Member, error) {
	return d.mcpMembers(McpConnection{ID: connectionID})
}

// McpCoveredMembers are the members the connection reaches now.
func (d *DAL) McpCoveredMembers(c McpConnection) ([]Member, error) { return d.mcpMembers(c) }

func (d *DAL) mcpMembers(c McpConnection) ([]Member, error) {
	all, err := d.ListMembers()
	if err != nil {
		return nil, err
	}
	rows, err := d.rdb.Query(`SELECT member_id FROM ai_tool_connection_member WHERE connection_id = ?`, c.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	picked := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		picked[id] = true
	}
	var out []Member
	for _, m := range all {
		if c.covers(m, picked[m.ID]) {
			out = append(out, m)
		}
	}
	return out, rows.Err()
}

func (c McpConnection) covers(m Member, picked bool) bool {
	if !ownsMailbox(m) || c.AllMembers {
		return ownsMailbox(m)
	}
	if m.Kind == KindOutsource {
		return c.AllOutsource
	}
	return picked
}

// McpReach is the connection as it stands now, nil once it is cut off, and
// whether it covers that member. Called inside inTx it reads that transaction.
func (d *DAL) McpReach(connectionID, memberID string) (c *McpConnection, covered bool, err error) {
	c, err = d.GetMcpConnection(connectionID)
	if err != nil || c == nil {
		return nil, false, err
	}
	m, err := d.GetMember(memberID)
	if err != nil || m == nil {
		return c, false, err
	}
	var picked bool
	err = d.rdb.QueryRow(`SELECT EXISTS (SELECT 1 FROM ai_tool_connection_member WHERE connection_id = ? AND member_id = ?)`,
		connectionID, memberID).Scan(&picked)
	return c, c.covers(*m, picked), err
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

func (d *DAL) TouchMcpConnection(id string, ts float64) error {
	_, err := d.wdb.Exec(`UPDATE ai_tool_connection SET last_used_ts = ? WHERE id = ?`, ts, id)
	return err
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

// HasChatToOwnerAfter: has the member written to the owner since that message?
func (d *DAL) HasChatToOwnerAfter(memberID string, after ChatMessage) (found bool, err error) {
	err = d.rdb.QueryRow(`SELECT EXISTS (SELECT 1 FROM chat_message
		WHERE sender = ? AND recipient = ? AND deleted_ts = 0 AND (ts, id) > (?, ?))`,
		memberID, wireOwnerID, after.TS, after.ID).Scan(&found)
	return found, err
}

// HasSentOwnerFile: does a message of the member to the owner, not deleted,
// carry the attachment?
func (d *DAL) HasSentOwnerFile(memberID, attachmentID string) (found bool, err error) {
	err = d.rdb.QueryRow(`SELECT EXISTS (SELECT 1 FROM chat_attachment_ref ref JOIN chat_message m ON m.id = ref.message_id
		WHERE ref.attachment_id = ? AND m.sender = ? AND m.recipient = ? AND NOT `+chatDeletedSQL("m.")+`)`,
		attachmentID, memberID, wireOwnerID).Scan(&found)
	return found, err
}

const ownerConversationSQL = `SELECT id, sender, recipient, body, ts, meta, deleted_ts FROM chat_message
	WHERE ((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)) AND deleted_ts = 0`

// ListOwnerConversationLatest is the end of what the owner and one member wrote
// to each other, oldest first.
func (d *DAL) ListOwnerConversationLatest(memberID string, limit int) ([]ChatMessage, error) {
	return d.queryChats(ownerConversationSQL+` ORDER BY ts DESC, id DESC LIMIT ?`,
		[]any{memberID, wireOwnerID, wireOwnerID, memberID, limit}, true)
}

// ListOwnerConversationAfter is what they wrote after a message, oldest first.
func (d *DAL) ListOwnerConversationAfter(memberID string, after ChatMessage, limit int) ([]ChatMessage, error) {
	return d.queryChats(ownerConversationSQL+` AND (ts, id) > (?, ?) ORDER BY ts, id LIMIT ?`,
		[]any{memberID, wireOwnerID, wireOwnerID, memberID, after.TS, after.ID, limit}, false)
}
