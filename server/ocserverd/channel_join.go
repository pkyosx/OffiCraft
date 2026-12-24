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
	"shared"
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
	channelJoinNoRecordMsg = "password join is not ready on this station: sign in with the password once on a browser that has already joined (or with enforce mode off) to set it up; after a reset with `ocserverd set-password`, restart the server first"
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
	alert      joinAlertMark
	// from is what the start came from. Kept because the finish may no longer say
	// it: a browser may send that one on a cached preflight after the page was
	// turned off, or directly after a start sent through the channel.
	from browserKeySource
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
		Identity: []byte(shared.ChannelServerName), PrivateKey: sk,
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
// was made with: after a password change by any path (including a host
// CLI that could not make a new one) the old record stops matching, so the old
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
// change, turning enforce mode on), the same as today.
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
	rec, _, err := cli.RegistrationFinalize(resp, []byte(shared.ChannelOpaqueClientID), []byte(shared.ChannelServerName))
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
	return &opaque.ClientRecord{RegistrationRecord: rec, CredentialIdentifier: st.CredID, ClientIdentity: []byte(shared.ChannelOpaqueClientID)}, nil
}

func opaqueRecordMatches(st storedOpaqueRecord, skmFP, phc string) bool {
	return phc != "" && st.SKMFP == skmFP && st.PHCFP == phcFingerprint(phc) && st.Conf == joinOpaqueConfID()
}

// passwordJoinReadyOnHost is passwordJoinReady (and not passwordJoinDisabled)
// for a host command, which has no running server: read only, so it never
// makes the identity or key material file that serve would make.
func passwordJoinReadyOnHost(d *DAL, phc string) bool {
	raw, err := opaqueKeyMaterialOnHost(d)
	if err != nil {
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

// opaqueKeyMaterialOnHost also fails when the identity key file is not usable,
// since password join needs both.
func opaqueKeyMaterialOnHost(d *DAL) ([]byte, error) {
	dbPath, err := d.filePath()
	if err != nil {
		return nil, err
	}
	idRaw, err := readOwnerOnlyFile(channelIdentityPathFor(dbPath))
	if err != nil {
		return nil, err
	}
	if _, err := parseChannelIdentity(idRaw); err != nil {
		return nil, err
	}
	raw, err := readOwnerOnlyFile(channelOpaqueKeyPathFor(dbPath))
	if err != nil {
		return nil, err
	}
	if _, err := joinOpaqueConf().DecodeServerKeyMaterial(raw); err != nil {
		return nil, err
	}
	return raw, nil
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
	s.storeOpaqueRecordOrWarn(password, s.authPasswordHash())
}

// storeOpaqueRecordOrWarn is for callers that succeed without the record:
// signing in, setting and changing the password.
func (s *apiServer) storeOpaqueRecordOrWarn(password, phc string) {
	if s.channelJoin == nil || phc == "" {
		return
	}
	if err := s.storeOpaqueRecord(password, phc); err != nil {
		log.Printf("[channel] WARN: could not store the password-join record: %v", err)
	}
}

var errPasswordResetOnHost = errors.New("the password was reset on the server host after this server started; restart the server first")

func (s *apiServer) storeOpaqueRecord(password, phc string) error {
	blob, err := s.channelJoin.buildOpaqueRecord(password, phc)
	if err != nil {
		return err
	}
	return s.dal.inTx(func(tx *writeTx) error {
		// Until the restart this process still signs in with the old password; its
		// record must not replace the one set-password stored for the new one.
		stored, err := getSettingOn(tx, settingPasswordHash)
		if err != nil {
			return err
		}
		if stored == nil || *stored != phc {
			return errPasswordResetOnHost
		}
		return putSettingOn(tx, settingOpaqueRecord, blob)
	})
}

// opaqueRecordOnHost makes the record for a host command. It makes no key
// file: serve makes a missing one, and a record made with another would not
// match it.
func opaqueRecordOnHost(d *DAL, password, phc string) (string, error) {
	raw, err := opaqueKeyMaterialOnHost(d)
	if err != nil {
		return "", err
	}
	skm, err := joinOpaqueConf().DecodeServerKeyMaterial(raw)
	if err != nil {
		return "", err
	}
	return newChannelJoinState(skm, raw).buildOpaqueRecord(password, phc)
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

func (j *channelJoinState) markCounted(id string, m joinAlertMark) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if sess := j.sessions[id]; sess != nil {
		sess.alert = m
	}
}

// take is single use: a replayed finish finds nothing, nor does an expired one.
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
	from, err := s.passwordJoinSourceOf(r)
	if err != nil {
		internalError(w, err)
		return
	}
	if from.consolePageOrigin != "" {
		allowed, err := consolePageAllowsOn(s.dal.rdb, from.consolePageOrigin)
		if err != nil {
			internalError(w, err)
			return
		}
		if !allowed {
			writeError(w, http.StatusForbidden, consolePageOffJoinMsg)
			return
		}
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
	if !s.channelJoin.put(id, &channelJoinSession{
		out: out, transcript: joinTranscript(ke1Raw, ke2Raw, serverSPKI), serverSPKI: serverSPKI,
		expires: time.Now().Add(channelJoinSessionTTL), from: from,
	}) {
		writeThrottled(w, throttleBurstWait)
		return
	}
	// Counted now, not when the session runs out: a guesser who stops sends
	// nothing more that could count it (join_alert.go).
	s.channelJoin.markCounted(id, s.countUnfinishedJoin())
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
	// KE3 proves the password, so this is not an unfinished guess; a wrong code
	// below is reported by the sign-in alert instead, which says more.
	s.uncountUnfinishedJoin(sess.alert)
	session := sess.out.SessionSecret
	var p joinClientPayload
	if joinOpen(session, sess.transcript, shared.ChannelJoinToStation, sealed, &p) != nil {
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
	from, err := s.passwordJoinSourceOf(r)
	if err != nil {
		internalError(w, err)
		return
	}
	label := "browser"
	if l := strings.TrimSpace(p.Label); l != "" {
		label = truncateRunes(l, channelKeyLabelMaxRunes)
	}
	key, token, ttl, err := s.joinBrowser(spki, label, sess.from, from)
	if err != nil {
		writeBrowserKeyError(w, err)
		return
	}
	log.Printf("[channel] browser key %s (%s…) %q joined by password", key.ID, channelKeyFingerprint(spki)[:16], label)
	out, err := joinSeal(session, sess.transcript, shared.ChannelJoinToBrowser, joinServerPayload{
		KeyID: key.ID, Status: key.Status, ServerPublicKey: sess.serverSPKI, Token: token, ExpiresIn: ttl,
	})
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelJoinFinishResultDTO{Sealed: base64.StdEncoding.EncodeToString(out)})
	s.tellAssistantBrowserJoined(browserJoinByPassword, key, "", time.Now())
}
