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
	channelKeyStatusRevoked = "revoked"

	channelMachineJoined    = "joined"
	channelMachineNotJoined = "not_joined"
	channelMachineConflict  = "conflict"
	// channelMachineRevoked: no live key, no mark, and a key it had was revoked.
	// Its warden holds itself offline and the station refuses a new key under
	// its credential, so only a join code brings it back.
	channelMachineRevoked = "revoked"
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

// machineChannelState is the machine's mark: "conflict" over "joined" over
// "revoked" over "not_joined".
func (d *DAL) machineChannelState(machineID string) (string, error) {
	conflict, err := d.GetChannelKeyConflict(machineID)
	if err != nil {
		return "", err
	}
	if conflict != nil {
		return channelMachineConflict, nil
	}
	live, err := d.LiveMachineChannelKey(machineID)
	if err != nil {
		return "", err
	}
	if live != nil {
		return channelMachineJoined, nil
	}
	revoked, err := d.machineHadRevokedKey(machineID)
	if err != nil {
		return "", err
	}
	if revoked {
		return channelMachineRevoked, nil
	}
	return channelMachineNotJoined, nil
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
	machineKeyRegistered      machineKeyVerdict = iota // new row
	machineKeyAlready                                  // same key presented again
	machineKeyConflict                                 // a different key already holds the machine
	machineKeyRevoked                                  // this key was revoked; never reactivated
	machineKeyHeldElsewhere                            // this key is live for another machine or a browser
	machineKeyAfterRevocation                          // the machine's keys were all revoked; only a join code rejoins it
)

func machineHadRevokedKeyOn(q sqlRowQuerier, machineID string) (bool, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM channel_client_key WHERE machine_id = ? AND status = 'revoked'`, machineID).Scan(&n)
	return n > 0, err
}

func (d *DAL) machineHadRevokedKey(machineID string) (bool, error) {
	return machineHadRevokedKeyOn(d.rdb, machineID)
}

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
				if other.MachineID == machineID {
					// Its own revoked key: the machine already reads "revoked", and a
					// conflict mark would hide that behind the attack signal.
					return nil
				}
			}
			return noteChannelKeyConflictOn(tx, machineID, spki, now)
		}
		// A revocation (reset on the server host, a refused key) is undone only
		// by the Owner's install command: a new key under the machine's old
		// credential would bring back whatever the revocation was meant to end.
		revoked, err := machineHadRevokedKeyOn(tx, machineID)
		if err != nil {
			return err
		}
		if revoked {
			// Not marked: the machine reads "revoked" and needs the same reinstall.
			verdict = machineKeyAfterRevocation
			return nil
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
