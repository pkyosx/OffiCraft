package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/bytemare/opaque"
)

const (
	// Same handling as channel-identity.key: owner-only file beside the
	// database, never in it. Losing it only invalidates the OPAQUE record,
	// which the next password sign-in rebuilds.
	channelOpaqueKeyFileName = "channel-opaque.key"
	// The owner's OPAQUE registration record, next to auth.password_hash.
	settingOpaqueRecord = "auth.opaque_record"

	channelJoinSessionTTL = 2 * time.Minute
	// channelJoinMaxInFlight: the join pool is separate from the login pool,
	// and half its size, so guessing through join (2 per floor) stays slower
	// than through /api/login (4 per floor).
	channelJoinMaxInFlight = 2
	channelJoinMaxPending  = 32
	// A pending browser that nobody approved in this long is deleted (lazily,
	// on list, poll, approve and new joins).
	channelJoinApproveWindow = 15 * time.Minute
	channelJoinMaxWaiting    = 3

	channelJoinStatusPath = "/api/channel/join/status"

	channelJoinRefusedMsg  = "the join did not complete: wrong password or code, or the exchange was altered on the way"
	channelJoinTooManyMsg  = "3 browsers are already waiting for approval: approve or reject them on a device that has already joined, or wait 15 minutes"
	channelJoinNoRecordMsg = "password join is not ready on this station: sign in with the password once on a browser that has already joined (or with enforce mode off) to set it up"
)

func channelOpaqueKeyPathFor(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), channelOpaqueKeyFileName)
}

type channelJoinState struct {
	skm   *opaque.ServerKeyMaterial
	skmFP string

	mu       sync.Mutex
	sessions map[string]*channelJoinSession
}

type channelJoinSession struct {
	out         *opaque.ServerOutput
	transcript  []byte
	commitment  []byte
	serverNonce []byte
	serverSPKI  []byte
	expires     time.Time
}

func loadOrCreateChannelJoin(path string) (*channelJoinState, error) {
	conf := joinOpaqueConf()
	raw, err := readOwnerOnlyFile(path)
	if err == nil {
		skm, derr := conf.DecodeServerKeyMaterial(raw)
		if derr == nil {
			return newChannelJoinState(skm, raw), nil
		}
		// Only the stored record depends on this file, and the next password
		// sign-in rebuilds it: replacing an unreadable file is what makes the
		// console's "sign in with the password once" advice true.
		aside := path + ".unreadable"
		if err := os.Rename(path, aside); err != nil {
			return nil, fmt.Errorf("%s: %v, and it could not be moved aside: %w", path, derr, err)
		}
		log.Printf("[channel] WARNING: %s could not be read as OPAQUE key material (%v); moved it to %s and made new key material", path, derr, aside)
		err = fs.ErrNotExist
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	sk, pk := conf.KeyGen()
	fresh := &opaque.ServerKeyMaterial{
		Identity: []byte(joinOpaqueServerID), PrivateKey: sk,
		PublicKeyBytes: pk.Encode(), OPRFGlobalSeed: conf.GenerateOPRFSeed(),
	}
	raw, created, err := createOwnerOnlyFile(path, fresh.Encode())
	if err != nil {
		return nil, err
	}
	if created {
		log.Printf("[channel] created OPAQUE key material %s", path)
	}
	skm, err := conf.DecodeServerKeyMaterial(raw)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return newChannelJoinState(skm, raw), nil
}

func newChannelJoinState(skm *opaque.ServerKeyMaterial, raw []byte) *channelJoinState {
	sum := sha256.Sum256(raw)
	return &channelJoinState{skm: skm, skmFP: hex.EncodeToString(sum[:]), sessions: map[string]*channelJoinSession{}}
}

func (j *channelJoinState) server() (*opaque.Server, error) {
	srv, err := joinOpaqueConf().Server()
	if err != nil {
		return nil, err
	}
	if err := srv.SetKeyMaterial(j.skm); err != nil {
		return nil, err
	}
	return srv, nil
}

// storedOpaqueRecord is bound to the key material and to the password hash it
// was made with: after a password change by any path (including the host CLI,
// which never sees this file) the old record stops matching, so the old
// password can no longer join. It is also bound to joinOpaqueConfID.
type storedOpaqueRecord struct {
	Record []byte `json:"record"`
	CredID []byte `json:"cred_id"`
	SKMFP  string `json:"skm_fp"`
	PHCFP  string `json:"phc_fp"`
	Conf   string `json:"conf"`
}

// joinOpaqueConfID names what a record can only be opened with: the suite and
// context, and the key-stretching parameters, which the library supplies as
// defaults outside the configuration. A record made under other values reads
// as no record, so the console asks for one password sign-in (which rebuilds
// it) instead of failing every join as a wrong password.
func joinOpaqueConfID() string {
	c := joinOpaqueConf()
	return fmt.Sprintf("%x %v", c.Serialize(), c.KSF.DefaultParameters())
}

func phcFingerprint(phc string) string {
	sum := sha256.Sum256([]byte(phc))
	return hex.EncodeToString(sum[:])
}

// buildOpaqueRecord runs both halves of OPAQUE registration in-process: the
// server holds the plaintext password at this moment anyway (sign-in, set,
// change), the same as today.
func (j *channelJoinState) buildOpaqueRecord(password, phc string) (string, error) {
	conf := joinOpaqueConf()
	srv, err := j.server()
	if err != nil {
		return "", err
	}
	cli, err := conf.Client()
	if err != nil {
		return "", err
	}
	req, err := cli.RegistrationInit([]byte(password))
	if err != nil {
		return "", err
	}
	credID := opaque.RandomBytes(32)
	resp, err := srv.RegistrationResponse(req, credID, nil)
	if err != nil {
		return "", err
	}
	rec, _, err := cli.RegistrationFinalize(resp, []byte(joinOpaqueClientID), []byte(joinOpaqueServerID))
	if err != nil {
		return "", err
	}
	blob, err := json.Marshal(storedOpaqueRecord{Record: rec.Serialize(), CredID: credID, SKMFP: j.skmFP, PHCFP: phcFingerprint(phc), Conf: joinOpaqueConfID()})
	return string(blob), err
}

// currentOpaqueRecord answers nil when no usable record exists.
func (s *apiServer) currentOpaqueRecord() (*opaque.ClientRecord, error) {
	j := s.channelJoin
	if j == nil {
		return nil, nil
	}
	raw, err := s.dal.GetSetting(settingOpaqueRecord)
	if err != nil || raw == nil {
		return nil, err
	}
	var st storedOpaqueRecord
	if err := json.Unmarshal([]byte(*raw), &st); err != nil {
		return nil, nil
	}
	phc := s.authPasswordHash()
	if phc == "" || st.SKMFP != j.skmFP || st.PHCFP != phcFingerprint(phc) || st.Conf != joinOpaqueConfID() {
		return nil, nil
	}
	srv, err := j.server()
	if err != nil {
		return nil, err
	}
	rec, err := srv.Deserialize.RegistrationRecord(st.Record)
	if err != nil {
		return nil, nil
	}
	return &opaque.ClientRecord{RegistrationRecord: rec, CredentialIdentifier: st.CredID, ClientIdentity: []byte(joinOpaqueClientID)}, nil
}

// passwordJoinDisabled: the identity or OPAQUE key material failed to load at
// startup, which no sign-in can repair.
func (s *apiServer) passwordJoinDisabled() bool {
	return s.channelID == nil || s.channelJoin == nil
}

func (s *apiServer) passwordJoinReady() bool {
	rec, err := s.currentOpaqueRecord()
	return err == nil && rec != nil
}

// ensureOpaqueRecord is called after a successful password sign-in: the first
// one after upgrading creates the record. A failure never fails the sign-in.
func (s *apiServer) ensureOpaqueRecord(password string) {
	if s.channelJoin == nil || s.passwordJoinReady() {
		return
	}
	s.storeOpaqueRecord(password, s.authPasswordHash())
}

func (s *apiServer) storeOpaqueRecord(password, phc string) {
	if s.channelJoin == nil || phc == "" {
		return
	}
	blob, err := s.channelJoin.buildOpaqueRecord(password, phc)
	if err == nil {
		err = s.dal.PutSetting(settingOpaqueRecord, blob)
	}
	if err != nil {
		log.Printf("[channel] WARN: could not store the password-join record: %v", err)
	}
}

func (j *channelJoinState) put(id string, sess *channelJoinSession) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	now := time.Now()
	for k, v := range j.sessions {
		if now.After(v.expires) {
			delete(j.sessions, k)
		}
	}
	if len(j.sessions) >= channelJoinMaxPending {
		return false
	}
	j.sessions[id] = sess
	return true
}

// take is single use: a replayed finish finds nothing.
func (j *channelJoinState) take(id string) *channelJoinSession {
	j.mu.Lock()
	defer j.mu.Unlock()
	sess := j.sessions[id]
	delete(j.sessions, id)
	if sess == nil || time.Now().After(sess.expires) {
		return nil
	}
	return sess
}

type channelJoinStartDTO struct {
	KE1        string `json:"ke1"`
	Commitment string `json:"commitment"`
}

type channelJoinStartResultDTO struct {
	JoinID          string `json:"join_id"`
	KE2             string `json:"ke2"`
	ServerPublicKey string `json:"server_public_key"`
	ServerNonce     string `json:"server_nonce"`
}

type channelJoinFinishDTO struct {
	JoinID string `json:"join_id"`
	KE3    string `json:"ke3"`
	Sealed string `json:"sealed"`
}

type channelJoinFinishResultDTO struct {
	Sealed string `json:"sealed"`
}

type channelKeyApproveDTO struct {
	ConfirmationCode string `json:"confirmation_code"`
}

type channelJoinStatusDTO struct {
	KeyID  string `json:"key_id"`
	Status string `json:"status"`
}

// POST /api/channel/join/start — public, and on the enforce allow-list. A
// request that parses, against an existing record, pays the refusal floor
// inside a join-throttle slot: a wrong password is only discovered by the
// browser (it cannot open the envelope and never sends finish), so the
// attempt itself is what must cost. Junk is refused before taking a slot.
func (s *apiServer) HandleChannelJoinStartApiChannelJoinStartPost(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	var body channelJoinStartDTO
	if !decodeJSONBodyRequired(w, r, &body, "ke1", "commitment") {
		return
	}
	if s.passwordJoinDisabled() {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	rec, err := s.currentOpaqueRecord()
	if err != nil {
		internalError(w, err)
		return
	}
	if rec == nil {
		writeError(w, http.StatusConflict, channelJoinNoRecordMsg)
		return
	}
	if n, err := s.dal.countWaitingBrowserKeys(channelJoinCutoff()); err != nil {
		internalError(w, err)
		return
	} else if n >= channelJoinMaxWaiting {
		writeError(w, http.StatusConflict, channelJoinTooManyMsg)
		return
	}
	ke1Raw, err := base64.StdEncoding.DecodeString(body.KE1)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "ke1 must be base64")
		return
	}
	commitment, err := base64.StdEncoding.DecodeString(body.Commitment)
	if err != nil || len(commitment) != sha256.Size {
		writeError(w, http.StatusUnprocessableEntity, "commitment must be base64 of 32 bytes")
		return
	}
	srv, err := s.channelJoin.server()
	if err != nil {
		internalError(w, err)
		return
	}
	ke1, err := srv.Deserialize.KE1(ke1Raw)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "ke1 is not a valid OPAQUE message")
		return
	}
	release, wait, blocked := s.joinThrottle.beginUpTo(channelJoinMaxInFlight)
	if blocked {
		writeThrottled(w, wait)
		return
	}
	defer release()
	defer s.holdFailureFloor(started)
	ke2, out, err := srv.GenerateKE2(ke1, rec)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "ke1 is not a valid OPAQUE message")
		return
	}
	ke2Raw := ke2.Serialize()
	serverSPKI := s.channelID.spki
	serverNonce := opaque.RandomBytes(joinNonceLen)
	id := "jn-" + newHexID(16)
	if !s.channelJoin.put(id, &channelJoinSession{
		out: out, transcript: joinTranscript(ke1Raw, commitment, ke2Raw, serverSPKI, serverNonce),
		commitment: commitment, serverNonce: serverNonce, serverSPKI: serverSPKI,
		expires: time.Now().Add(channelJoinSessionTTL),
	}) {
		writeThrottled(w, throttleBurstWait)
		return
	}
	writeJSON(w, http.StatusOK, channelJoinStartResultDTO{
		JoinID: id, KE2: base64.StdEncoding.EncodeToString(ke2Raw),
		ServerPublicKey: base64.StdEncoding.EncodeToString(serverSPKI),
		ServerNonce:     base64.StdEncoding.EncodeToString(serverNonce),
	})
}

// POST /api/channel/join/finish — public, on the enforce allow-list. KE3
// proves the password; the sealed payload (2FA code + browser key) is opened
// with the session key, so a relay can neither read nor alter it.
func (s *apiServer) HandleChannelJoinFinishApiChannelJoinFinishPost(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	var body channelJoinFinishDTO
	if !decodeJSONBodyRequired(w, r, &body, "join_id", "ke3", "sealed") {
		return
	}
	if s.passwordJoinDisabled() {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	release, wait, blocked := s.joinThrottle.beginUpTo(channelJoinMaxInFlight)
	if blocked {
		writeThrottled(w, wait)
		return
	}
	defer release()
	refuse := func() {
		s.holdFailureFloor(started)
		writeError(w, http.StatusUnauthorized, channelJoinRefusedMsg)
	}
	sess := s.channelJoin.take(body.JoinID)
	ke3Raw, err1 := base64.StdEncoding.DecodeString(body.KE3)
	sealed, err2 := base64.StdEncoding.DecodeString(body.Sealed)
	if sess == nil || err1 != nil || err2 != nil {
		refuse()
		return
	}
	srv, err := s.channelJoin.server()
	if err != nil {
		internalError(w, err)
		return
	}
	ke3, err := srv.Deserialize.KE3(ke3Raw)
	if err != nil || srv.LoginFinish(ke3, sess.out.ClientMAC) != nil {
		refuse()
		return
	}
	session := sess.out.SessionSecret
	var p joinClientPayload
	if joinOpen(session, sess.transcript, "c2s", sealed, &p) != nil {
		refuse()
		return
	}
	// The key and nonce revealed here must be the ones committed to in start,
	// before this side's key and nonce were sent: a relay that swaps in another
	// key now (to grind a matching code) fails this check.
	if len(p.Nonce) != joinNonceLen || subtle.ConstantTimeCompare(joinCommitment(p.Nonce, p.PublicKey), sess.commitment) != 1 {
		refuse()
		return
	}
	factorOK, err := s.verifyAndSpendTOTP(p.Code, time.Now().Unix())
	if err != nil {
		internalError(w, err)
		return
	}
	if !factorOK {
		s.noteFactorRefusedAfterCorrectPassword(time.Now())
		refuse()
		return
	}
	spki, refusal := parseChannelPublicKey(base64.StdEncoding.EncodeToString(p.PublicKey))
	if refusal != "" {
		writeError(w, http.StatusUnprocessableEntity, refusal)
		return
	}
	code, err := joinConfirmationCode(session, sess.transcript, p.Nonce, sess.serverNonce, p.PublicKey, sess.serverSPKI)
	if err != nil {
		internalError(w, err)
		return
	}
	label := "browser"
	if l := strings.TrimSpace(p.Label); l != "" {
		label = truncateRunes(l, channelKeyLabelMaxRunes)
	}
	key, err := s.dal.insertPendingBrowserKey(spki, label, code, nowSecs())
	if errors.Is(err, errChannelBrowserKeyRefused) {
		writeError(w, http.StatusConflict, channelBrowserKeyRefusedMsg)
		return
	}
	if errors.Is(err, errChannelJoinTooMany) {
		writeError(w, http.StatusConflict, channelJoinTooManyMsg)
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	log.Printf("[channel] browser key %s (%s…) %q joined by password, waiting for approval", key.ID, channelKeyFingerprint(spki)[:16], label)
	out, err := joinSeal(session, sess.transcript, "s2c", joinServerPayload{
		KeyID: key.ID, Status: key.Status, ServerPublicKey: sess.serverSPKI, ConfirmationCode: code,
	})
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelJoinFinishResultDTO{Sealed: base64.StdEncoding.EncodeToString(out)})
}

// GET /api/channel/join/status — only through the channel, and the one thing
// a pending browser key may reach (channel_gateway.go).
func (s *apiServer) HandleChannelJoinStatusApiChannelJoinStatusGet(w http.ResponseWriter, r *http.Request) {
	p, ok := channelPeerFrom(r.Context())
	if !ok || p.KeyKind != channelKeyKindBrowser {
		writeError(w, http.StatusConflict, "ask for the join status through the encrypted channel, with this browser's key")
		return
	}
	k, err := s.dal.GetChannelClientKey(p.KeyID)
	if err != nil {
		internalError(w, err)
		return
	}
	if k == nil {
		writeError(w, http.StatusNotFound, "no channel client key "+p.KeyID)
		return
	}
	writeJSON(w, http.StatusOK, channelJoinStatusDTO{KeyID: k.ID, Status: k.Status})
}

// POST /api/channel/keys/{key_id}/approve — owner, through the channel only,
// not an MCP tool: a persuaded AI member must not be able to let a device in.
func (s *apiServer) HandleChannelKeyApproveApiChannelKeysKeyIdApprovePost(w http.ResponseWriter, r *http.Request, keyId string) {
	if !requestViaChannel(r) {
		writeError(w, http.StatusConflict, "approve a new browser from a device that has already joined the encrypted channel")
		return
	}
	var body channelKeyApproveDTO
	if !decodeJSONBodyRequired(w, r, &body, "confirmation_code") {
		return
	}
	k, err := s.dal.GetChannelClientKey(keyId)
	if err != nil {
		internalError(w, err)
		return
	}
	if k == nil {
		writeError(w, http.StatusNotFound, "no channel client key "+keyId)
		return
	}
	if k.Kind != channelKeyKindBrowser || k.Status != channelKeyStatusPending {
		writeError(w, http.StatusConflict, "only a browser waiting for approval can be approved; this key is "+k.Status)
		return
	}
	if k.CreatedTS < channelJoinCutoff() {
		if err := s.dal.expirePendingBrowserKeys(channelJoinCutoff()); err != nil {
			internalError(w, err)
			return
		}
		writeError(w, http.StatusConflict, "this join request is older than 15 minutes and was removed; join again from the new browser")
		return
	}
	// The Owner approves the code they compared, not a row position: a stale
	// list must not approve a different pending browser.
	stored := s.joinCodeFor(keyId)
	if stored == nil || subtle.ConstantTimeCompare([]byte(*stored), []byte(body.ConfirmationCode)) != 1 {
		writeError(w, http.StatusConflict, "the confirmation code does not match this waiting browser; reload the list and compare again")
		return
	}
	if err := s.dal.activatePendingBrowserKey(keyId); err != nil {
		var refusal *txRefusal
		if errors.As(err, &refusal) {
			writeTxError(w, err)
			return
		}
		internalError(w, err)
		return
	}
	log.Printf("[channel] browser key %s approved", keyId)
	s.HandleChannelStatusApiChannelStatusGet(w, r)
}

// joinCodeFor is the confirmation code of a pending browser key, or nil.
func (s *apiServer) joinCodeFor(keyID string) *string {
	var code string
	err := s.dal.rdb.QueryRow(`SELECT confirmation_code FROM channel_join_request WHERE key_id = ?`, keyID).Scan(&code)
	if err != nil {
		return nil
	}
	return &code
}

var errChannelJoinTooMany = errors.New(channelJoinTooManyMsg)

func channelJoinCutoff() float64 { return nowSecs() - channelJoinApproveWindow.Seconds() }

// expirePendingBrowserKeys deletes the browser keys nobody approved in time,
// with their codes: they leave the list and can no longer open the channel.
func (d *DAL) expirePendingBrowserKeys(cutoff float64) error {
	return d.inTx(func(tx *writeTx) error { return expirePendingBrowserKeysOn(tx, cutoff) })
}

func expirePendingBrowserKeysOn(tx *writeTx, cutoff float64) error {
	const expired = `SELECT id FROM channel_client_key WHERE kind = 'browser' AND status = 'pending' AND created_ts < ?`
	if _, err := tx.Exec(`DELETE FROM channel_join_request WHERE key_id IN (`+expired+`)`, cutoff); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM channel_client_key WHERE id IN (`+expired+`)`, cutoff)
	return err
}

func (d *DAL) countWaitingBrowserKeys(cutoff float64) (int, error) {
	var n int
	err := d.rdb.QueryRow(`SELECT COUNT(*) FROM channel_client_key WHERE kind = 'browser' AND status = 'pending' AND created_ts >= ?`, cutoff).Scan(&n)
	return n, err
}

func (d *DAL) insertPendingBrowserKey(spki []byte, label, code string, now float64) (ChannelClientKey, error) {
	out := ChannelClientKey{
		ID: "ck-" + newHexID(12), PublicKey: spki, Kind: channelKeyKindBrowser,
		Label: label, Status: channelKeyStatusPending, CreatedTS: now,
	}
	err := d.inTx(func(tx *writeTx) error {
		cutoff := now - channelJoinApproveWindow.Seconds()
		if err := expirePendingBrowserKeysOn(tx, cutoff); err != nil {
			return err
		}
		var waiting int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM channel_client_key WHERE kind = 'browser' AND status = 'pending'`).Scan(&waiting); err != nil {
			return err
		}
		if waiting >= channelJoinMaxWaiting {
			return errChannelJoinTooMany
		}
		var exists int
		err := tx.QueryRow(`SELECT 1 FROM channel_client_key WHERE public_key = ?`, spki).Scan(&exists)
		if err == nil {
			return errChannelBrowserKeyRefused
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err := insertChannelClientKeyOn(tx, out); err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT INTO channel_join_request (key_id, confirmation_code, created_ts) VALUES (?, ?, ?)`, out.ID, code, now)
		return err
	})
	return out, err
}

func (d *DAL) activatePendingBrowserKey(keyID string) error {
	return d.inTx(func(tx *writeTx) error {
		res, err := tx.Exec(`UPDATE channel_client_key SET status = 'active' WHERE id = ? AND status = 'pending'`, keyID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return refuseInTx(http.StatusConflict, "this key is no longer waiting for approval")
		}
		_, err = tx.Exec(`DELETE FROM channel_join_request WHERE key_id = ?`, keyID)
		return err
	})
}

// pendingKeyMayReach is the whole surface a pending browser key gets inside
// the channel.
func pendingKeyMayReach(r *http.Request) bool {
	return r.Method == http.MethodGet && r.URL.Path == channelJoinStatusPath && r.URL.RawPath == ""
}
