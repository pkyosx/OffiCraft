package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
)

const (
	channelKeyKindMachine = "machine"
	channelKeyKindBrowser = "browser"

	channelKeyStatusActive  = "active"
	channelKeyStatusPending = "pending"
	channelKeyStatusRevoked = "revoked"
)

type ChannelClientKey struct {
	ID         string
	PublicKey  []byte // DER SubjectPublicKeyInfo
	Kind       string
	MachineID  string // "" when NULL
	Label      string
	Status     string
	CreatedTS  float64
	LastSeenTS *float64
}

type ChannelKeyConflict struct {
	MachineID     string
	FirstTS       float64
	LastTS        float64
	Attempts      int
	LastPublicKey []byte
}

// Logging only; the handshake always compares the whole key.
func channelKeyFingerprint(spki []byte) string {
	sum := sha256.Sum256(spki)
	return hex.EncodeToString(sum[:])
}

const channelClientKeyColumns = `id, public_key, kind, machine_id, label, status, created_ts, last_seen_ts`

func scanChannelClientKey(row interface{ Scan(...any) error }) (ChannelClientKey, error) {
	var k ChannelClientKey
	var machine sql.NullString
	err := row.Scan(&k.ID, &k.PublicKey, &k.Kind, &machine, &k.Label, &k.Status, &k.CreatedTS, &k.LastSeenTS)
	k.MachineID = machine.String
	return k, err
}

func oneChannelClientKey(row *sql.Row) (*ChannelClientKey, error) {
	k, err := scanChannelClientKey(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &k, nil
}

func (d *DAL) GetChannelClientKeyByPublicKey(spki []byte) (*ChannelClientKey, error) {
	return oneChannelClientKey(d.rdb.QueryRow(`SELECT `+channelClientKeyColumns+` FROM channel_client_key
		WHERE public_key = ?`, spki))
}

func (d *DAL) GetChannelClientKey(id string) (*ChannelClientKey, error) {
	return oneChannelClientKey(d.rdb.QueryRow(`SELECT `+channelClientKeyColumns+` FROM channel_client_key
		WHERE id = ?`, id))
}

// liveMachineChannelKeyOn is the machine's one non-revoked key, or nil.
func liveMachineChannelKeyOn(q sqlRowQuerier, machineID string) (*ChannelClientKey, error) {
	return oneChannelClientKey(q.QueryRow(`SELECT `+channelClientKeyColumns+` FROM channel_client_key
		WHERE machine_id = ? AND status != 'revoked'`, machineID))
}

func (d *DAL) LiveMachineChannelKey(machineID string) (*ChannelClientKey, error) {
	return liveMachineChannelKeyOn(d.rdb, machineID)
}

// machineKeyRemovedOn: the Owner removed a key of this machine and no join
// code has given it a live one since. A join code's replacement revokes keys
// too, but always leaves the new one live.
func machineKeyRemovedOn(q sqlRowQuerier, machineID string) (bool, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM channel_client_key WHERE machine_id = ? AND status = 'revoked'
		AND NOT EXISTS (SELECT 1 FROM channel_client_key WHERE machine_id = ? AND status != 'revoked')`,
		machineID, machineID).Scan(&n)
	return n > 0, err
}

func (d *DAL) MachineKeyRemoved(machineID string) (bool, error) {
	return machineKeyRemovedOn(d.rdb, machineID)
}

func (d *DAL) ListChannelClientKeys() ([]ChannelClientKey, error) {
	rows, err := d.rdb.Query(`SELECT ` + channelClientKeyColumns + ` FROM channel_client_key ORDER BY created_ts, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChannelClientKey
	for rows.Next() {
		k, err := scanChannelClientKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

func (d *DAL) CountChannelClientKeys() (int, error) {
	var n int
	err := d.rdb.QueryRow(`SELECT COUNT(*) FROM channel_client_key WHERE status != 'revoked'`).Scan(&n)
	return n, err
}

func insertChannelClientKeyOn(ex sqlExecer, k ChannelClientKey) error {
	var machine any
	if k.MachineID != "" {
		machine = k.MachineID
	}
	_, err := ex.Exec(`INSERT INTO channel_client_key (`+channelClientKeyColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		k.ID, k.PublicKey, k.Kind, machine, k.Label, k.Status, k.CreatedTS, k.LastSeenTS)
	return err
}

func (d *DAL) SetChannelClientKeyStatus(id, status string) (bool, error) {
	return setChannelClientKeyStatusOn(d.wdb, id, status)
}

func setChannelClientKeyStatusOn(ex sqlExecer, id, status string) (bool, error) {
	res, err := ex.Exec(`UPDATE channel_client_key SET status = ? WHERE id = ?`, status, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func revokeMachineChannelKeysOn(tx *writeTx, machineID string) error {
	_, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE machine_id = ? AND status != 'revoked'`, machineID)
	return err
}

func (d *DAL) TouchChannelClientKey(id string, ts float64) error {
	_, err := d.wdb.Exec(`UPDATE channel_client_key SET last_seen_ts = ? WHERE id = ?`, ts, id)
	return err
}

func noteChannelKeyConflictOn(ex sqlExecer, machineID string, spki []byte, ts float64) error {
	_, err := ex.Exec(`INSERT INTO channel_key_conflict (machine_id, first_ts, last_ts, attempts, last_public_key)
		VALUES (?, ?, ?, 1, ?)
		ON CONFLICT(machine_id) DO UPDATE SET last_ts = excluded.last_ts, attempts = attempts + 1,
			last_public_key = excluded.last_public_key`, machineID, ts, ts, spki)
	return err
}

func (d *DAL) GetChannelKeyConflict(machineID string) (*ChannelKeyConflict, error) {
	var c ChannelKeyConflict
	err := d.rdb.QueryRow(`SELECT machine_id, first_ts, last_ts, attempts, last_public_key
		FROM channel_key_conflict WHERE machine_id = ?`, machineID).
		Scan(&c.MachineID, &c.FirstTS, &c.LastTS, &c.Attempts, &c.LastPublicKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

type machineKeyVerdict int

const (
	machineKeyRegistered     machineKeyVerdict = iota // new row
	machineKeyAlready                                 // same key presented again
	machineKeyConflict                                // a different key already holds the machine
	machineKeyRevoked                                 // this key was removed by the Owner; never reactivated
	machineKeyHeldElsewhere                           // this key is live for another machine or a browser
	machineKeyMachineRemoved                          // the Owner removed a key of this machine; any key is refused
)

// registerMachineChannelKey enforces one registration per machine in one
// transaction. A conflict is recorded (and committed) rather than returned as
// an error, so the red mark survives the refusal. errNotFound: the machine is
// not (or no longer) on the roster.
func (d *DAL) registerMachineChannelKey(machineID string, spki []byte, label string, now float64) (ChannelClientKey, machineKeyVerdict, error) {
	var out ChannelClientKey
	verdict := machineKeyRegistered
	err := d.inTx(func(tx *writeTx) error {
		// Checked again here, not only by the caller: a delete committing between
		// the caller's read and this write would otherwise leave the deleted
		// machine an active key.
		if _, err := resolveMachineOn(tx, machineID); err != nil {
			return err
		}
		cur, err := liveMachineChannelKeyOn(tx, machineID)
		if err != nil {
			return err
		}
		if cur != nil {
			if bytes.Equal(cur.PublicKey, spki) {
				out, verdict = *cur, machineKeyAlready
				return nil
			}
			out, verdict = *cur, machineKeyConflict
			return noteChannelKeyConflictOn(tx, machineID, spki, now)
		}
		// The same key registered for a different machine (or as a browser)
		// is a conflict for THIS machine too: one private key, two identities.
		other, err := oneChannelClientKey(tx.QueryRow(`SELECT `+channelClientKeyColumns+`
			FROM channel_client_key WHERE public_key = ?`, spki))
		if err != nil {
			return err
		}
		if other != nil {
			out, verdict = *other, machineKeyHeldElsewhere
			if other.Status == channelKeyStatusRevoked {
				verdict = machineKeyRevoked
			}
			return noteChannelKeyConflictOn(tx, machineID, spki, now)
		}
		// A removed key is the Owner's answer to a machine credential that may be in
		// other hands, so that credential must not register a replacement: only a
		// join code (replaceMachineChannelKey) brings the machine back.
		removed, err := machineKeyRemovedOn(tx, machineID)
		if err != nil {
			return err
		}
		if removed {
			verdict = machineKeyMachineRemoved
			return noteChannelKeyConflictOn(tx, machineID, spki, now)
		}
		out = ChannelClientKey{
			ID:        "ck-" + newHexID(12),
			PublicKey: spki,
			Kind:      channelKeyKindMachine,
			MachineID: machineID,
			Label:     label,
			Status:    channelKeyStatusActive,
			CreatedTS: now,
		}
		if err := insertChannelClientKeyOn(tx, out); err != nil {
			return err
		}
		// The machine's first key: the only mark it can carry is from presenting a
		// key another identity holds.
		_, err = tx.Exec(`DELETE FROM channel_key_conflict WHERE machine_id = ?`, machineID)
		return err
	})
	return out, verdict, err
}

// replaceMachineChannelKey is the join-code path: the Owner's explicit
// (re)install, so it revokes every earlier key of the machine, clears its
// conflict mark and makes spki the one active key, in one transaction.
// inUse reports a key already registered under any identity (left untouched).
// errNotFound: the machine is not (or no longer) on the roster.
func (d *DAL) replaceMachineChannelKey(machineID string, spki []byte, label string, now float64) (key ChannelClientKey, inUse bool, err error) {
	err = d.inTx(func(tx *writeTx) error {
		// See registerMachineChannelKey: a delete may commit after the caller's read.
		if _, err := resolveMachineOn(tx, machineID); err != nil {
			return err
		}
		other, err := oneChannelClientKey(tx.QueryRow(`SELECT `+channelClientKeyColumns+`
			FROM channel_client_key WHERE public_key = ?`, spki))
		if err != nil {
			return err
		}
		if other != nil {
			inUse = true
			return nil
		}
		if _, err := tx.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE machine_id = ?`, machineID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM channel_key_conflict WHERE machine_id = ?`, machineID); err != nil {
			return err
		}
		key = ChannelClientKey{
			ID:        "ck-" + newHexID(12),
			PublicKey: spki,
			Kind:      channelKeyKindMachine,
			MachineID: machineID,
			Label:     label,
			Status:    channelKeyStatusActive,
			CreatedTS: now,
		}
		return insertChannelClientKeyOn(tx, key)
	})
	return key, inUse, err
}
