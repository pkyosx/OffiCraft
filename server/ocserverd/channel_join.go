package main

import (
	"crypto/sha256"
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

	channelJoinRefusedMsg  = "the join did not complete: wrong password or code, or the exchange was altered on the way"
	channelJoinNoRecordMsg = "password join is not ready on this station: sign in with the password once on a browser that has already joined (or with enforce mode off) to set it up"
	// Enforce mode is public (the page carries it), so this answers at once.
	channelJoinEnforceOffMsg = "enforce mode is off on this station: sign in with the password instead (the browser joins the encrypted channel after the sign-in)"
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
	out        *opaque.ServerOutput
	transcript []byte
	serverSPKI []byte
	expires    time.Time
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
	return &channelJoinState{skm: skm, skmFP: opaqueKeyMaterialFingerprint(raw), sessions: map[string]*channelJoinSession{}}
}

func opaqueKeyMaterialFingerprint(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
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
	if !opaqueRecordMatches(st, j.skmFP, s.authPasswordHash()) {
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

func opaqueRecordMatches(st storedOpaqueRecord, skmFP, phc string) bool {
	return phc != "" && st.SKMFP == skmFP && st.PHCFP == phcFingerprint(phc) && st.Conf == joinOpaqueConfID()
}

// passwordJoinReadyOnHost is passwordJoinReady (and not passwordJoinDisabled)
// for a host command, which has no running server: read only, so it never
// makes the identity or key material file that serve would make.
func passwordJoinReadyOnHost(d *DAL, phc string) bool {
	dbPath, err := d.filePath()
	if err != nil {
		return false
	}
	idRaw, err := readOwnerOnlyFile(channelIdentityPathFor(dbPath))
	if err != nil {
		return false
	}
	if _, err := parseChannelIdentity(idRaw); err != nil {
		return false
	}
	raw, err := readOwnerOnlyFile(channelOpaqueKeyPathFor(dbPath))
	if err != nil {
		return false
	}
	if _, err := joinOpaqueConf().DecodeServerKeyMaterial(raw); err != nil {
		return false
	}
	blob, err := d.GetSetting(settingOpaqueRecord)
	if err != nil || blob == nil {
		return false
	}
	var st storedOpaqueRecord
	if json.Unmarshal([]byte(*blob), &st) != nil {
		return false
	}
	return opaqueRecordMatches(st, opaqueKeyMaterialFingerprint(raw), phc)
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

// put also answers how many sessions it found expired unused: each is a join
// that was started and never finished (join_alert.go).
func (j *channelJoinState) put(id string, sess *channelJoinSession) (ok bool, expired int) {
	j.mu.Lock()
	defer j.mu.Unlock()
	now := time.Now()
	for k, v := range j.sessions {
		if now.After(v.expires) {
			delete(j.sessions, k)
			expired++
		}
	}
	if len(j.sessions) >= channelJoinMaxPending {
		return false, expired
	}
	j.sessions[id] = sess
	return true, expired
}

// take is single use: a replayed finish finds nothing. expired: the session
// existed but had run out, so it ends as an unfinished join.
func (j *channelJoinState) take(id string) (sess *channelJoinSession, expired bool) {
	j.mu.Lock()
	defer j.mu.Unlock()
	sess = j.sessions[id]
	delete(j.sessions, id)
	if sess == nil {
		return nil, false
	}
	if time.Now().After(sess.expires) {
		return nil, true
	}
	return sess, false
}

type channelJoinStartDTO struct {
	KE1 string `json:"ke1"`
}

type channelJoinStartResultDTO struct {
	JoinID          string `json:"join_id"`
	KE2             string `json:"ke2"`
	ServerPublicKey string `json:"server_public_key"`
}

type channelJoinFinishDTO struct {
	JoinID string `json:"join_id"`
	KE3    string `json:"ke3"`
	Sealed string `json:"sealed"`
}

type channelJoinFinishResultDTO struct {
	Sealed string `json:"sealed"`
}

// passwordJoinRefusedWhileOff: with enforce mode off the console signs in and
// registers its key instead, so the join would only be one more public door
// that checks the password.
func (s *apiServer) passwordJoinRefusedWhileOff(w http.ResponseWriter) bool {
	if s.channelEnforceOn() {
		return false
	}
	writeError(w, http.StatusConflict, channelJoinEnforceOffMsg)
	return true
}

// POST /api/channel/join/start — public, and on the enforce allow-list. A
// request that parses, against an existing record, pays the refusal floor
// inside a join-throttle slot: a wrong password is only discovered by the
// browser (it cannot open the envelope and never sends finish), so the
// attempt itself is what must cost. Junk is refused before taking a slot.
func (s *apiServer) HandleChannelJoinStartApiChannelJoinStartPost(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	var body channelJoinStartDTO
	if !decodeJSONBodyRequired(w, r, &body, "ke1") {
		return
	}
	if s.passwordJoinRefusedWhileOff(w) {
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
	ke1Raw, err := base64.StdEncoding.DecodeString(body.KE1)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "ke1 must be base64")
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
	id := "jn-" + newHexID(16)
	stored, expired := s.channelJoin.put(id, &channelJoinSession{
		out: out, transcript: joinTranscript(ke1Raw, ke2Raw, serverSPKI), serverSPKI: serverSPKI,
		expires: time.Now().Add(channelJoinSessionTTL),
	})
	s.noteUnfinishedJoins(expired, time.Now())
	if !stored {
		writeThrottled(w, throttleBurstWait)
		return
	}
	writeJSON(w, http.StatusOK, channelJoinStartResultDTO{
		JoinID: id, KE2: base64.StdEncoding.EncodeToString(ke2Raw),
		ServerPublicKey: base64.StdEncoding.EncodeToString(serverSPKI),
	})
}

// POST /api/channel/join/finish — public, on the enforce allow-list. KE3
// proves the password; the sealed payload (2FA code + browser key) is opened
// with the session key, so a relay can neither read nor alter it.
//
// 🔴 Success signs the browser in (the owner token goes back sealed under the
// same key), so every check /api/login makes before minting must hold here
// too: the password, then the second factor through verifyAndSpendTOTP.
// Dropping one makes this the weaker door to an owner token.
func (s *apiServer) HandleChannelJoinFinishApiChannelJoinFinishPost(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	var body channelJoinFinishDTO
	if !decodeJSONBodyRequired(w, r, &body, "join_id", "ke3", "sealed") {
		return
	}
	if s.passwordJoinRefusedWhileOff(w) {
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
	sess, expired := s.channelJoin.take(body.JoinID)
	if expired {
		s.noteUnfinishedJoins(1, time.Now())
	}
	// Every answer below but the success ends a started join unfinished.
	finished := false
	if sess != nil {
		defer func() {
			if !finished {
				s.noteUnfinishedJoins(1, time.Now())
			}
		}()
	}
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
	// Minted before the key is stored, so a station that cannot sign (no
	// signing key) stores no key it cannot hand a session to.
	token, ttl, err := s.freshOwnerToken()
	if err != nil {
		internalError(w, err)
		return
	}
	label := "browser"
	if l := strings.TrimSpace(p.Label); l != "" {
		label = truncateRunes(l, channelKeyLabelMaxRunes)
	}
	key, _, err := s.dal.registerBrowserChannelKey(spki, label, nowSecs())
	if errors.Is(err, errChannelBrowserKeyRefused) {
		writeError(w, http.StatusConflict, channelBrowserKeyRefusedMsg)
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	log.Printf("[channel] browser key %s (%s…) %q joined by password", key.ID, channelKeyFingerprint(spki)[:16], label)
	out, err := joinSeal(session, sess.transcript, "s2c", joinServerPayload{
		KeyID: key.ID, Status: key.Status, ServerPublicKey: sess.serverSPKI, Token: token, ExpiresIn: ttl,
	})
	if err != nil {
		internalError(w, err)
		return
	}
	finished = true
	writeJSON(w, http.StatusOK, channelJoinFinishResultDTO{Sealed: base64.StdEncoding.EncodeToString(out)})
}
