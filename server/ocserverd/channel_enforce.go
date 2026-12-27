package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"ocserverd/txguard"
	"shared"
)

const (
	// Turned ON by the owner (POST /api/channel/enforce) or the host CLI; turned
	// OFF only by the host CLI. 🔴 Keep it out of GET/PATCH /api/settings: a page
	// served to the browser could otherwise switch the protection off.
	settingChannelEnforce = "transport.channel_enforce"
	// Written by the first-run activation only, so a station upgraded from an
	// earlier version never has it. While it stands and enforce mode is off,
	// the first browser registration that finds the migration complete turns
	// enforce mode on (api_channel_browser_key.go). `channel-enforce off`
	// deletes it.
	settingChannelAutoEnforce = "transport.channel_auto_enforce"
	// Keys dropped from the token ring when enforce mode was turned on, kept so
	// share links signed under them keep verifying.
	settingShareRetainedKeys = "auth.share_retained_keys"

	// A running serve follows the host CLI within this long; the API switch
	// updates the cache at once.
	channelEnforceRecheck = 2 * time.Second

	channelRequiredMsg = "this station only accepts requests through the encrypted channel"
	// The header marks the refusal on any status, as X-OC-Auth-Refusal does for
	// the superseded agent. Its code, channelRequiredCode, lives with the rest
	// of the closed code vocabulary in server.go.
	channelRequiredHeader = "X-OC-Channel-Required"

	channelEnforcePasswordJoinDisabledMsg = "enforce mode cannot be turned on from the console: the key material new browsers need " +
		"to join with the password is unusable on this server; fix it on the server host (the server's startup log says why)"
	channelEnforceRecordFailedMsg = "enforce mode was not turned on: the server could not make or store the record new browsers need " +
		"to join with the password: "
)

func loadShareRetainedKeys(q sqlRowQuerier) ([]signingKey, error) {
	raw, err := getSettingOn(q, settingShareRetainedKeys)
	if err != nil || raw == nil || *raw == "" {
		return nil, err
	}
	var stored []storedKey
	if err := json.Unmarshal([]byte(*raw), &stored); err != nil {
		return nil, fmt.Errorf("settings %s: not valid JSON: %v", settingShareRetainedKeys, err)
	}
	out := make([]signingKey, 0, len(stored))
	for _, s := range stored {
		key, err := base64.RawURLEncoding.DecodeString(s.Key)
		if err != nil || len(key) == 0 || s.ID == "" {
			return nil, fmt.Errorf("settings %s: key %q is not valid", settingShareRetainedKeys, s.ID)
		}
		out = append(out, signingKey{ID: s.ID, Key: key, CreatedTS: s.CreatedTS})
	}
	return out, nil
}

func (k *keyring) shareVerifySecrets() [][]byte {
	out := k.verifySecrets()
	k.mu.RLock()
	defer k.mu.RUnlock()
	for _, key := range k.shareOnly {
		out = append(out, key.Key)
	}
	return out
}

func storedKeysJSON(keys []signingKey) (string, error) {
	stored := make([]storedKey, 0, len(keys))
	for _, key := range keys {
		stored = append(stored, storedKey{ID: key.ID, Key: base64.RawURLEncoding.EncodeToString(key.Key), CreatedTS: key.CreatedTS})
	}
	blob, err := json.Marshal(stored)
	return string(blob), err
}

// enableChannelEnforce writes the switch, a fresh signing key, and the removal
// of every other key in ONE transaction: enforce on with the old keys still
// verifying would leave every leaked credential alive behind the switch.
// The keys it retires are the stored ones (changeRing says why).
// Already on: nothing is written and turnedOn is false, so a second press
// signs no other session out. The first-run mark is left: with enforce on it
// does nothing, and `off` removes it.
func (k *keyring) enableChannelEnforce(d *DAL) (turnedOn bool, err error) {
	key, err := newSigningKeyBytes()
	if err != nil {
		return false, err
	}
	id, err := newKeyID()
	if err != nil {
		return false, err
	}
	k.writeMu.Lock()
	defer k.writeMu.Unlock()
	next := []signingKey{{ID: id, Key: key, CreatedTS: nowSecs()}}
	// Taken before the transaction: no lock may be taken while holding it.
	inMemory := k.stored()
	var retained []signingKey
	if err := d.inTx(func(tx *writeTx) error {
		on, err := getSettingOn(tx, settingChannelEnforce)
		if err != nil {
			return err
		}
		if on != nil && *on == "true" {
			return nil
		}
		turnedOn = true
		ring, err := storedRingOn(tx)
		if err != nil {
			return err
		}
		if ring == nil {
			ring = inMemory
		}
		retained = append([]signingKey(nil), ring.shareOnly...)
		seen := map[string]bool{}
		for _, r := range retained {
			seen[r.ID] = true
		}
		for _, old := range ring.keys {
			if !seen[old.ID] {
				retained = append(retained, old)
			}
		}
		retainedJSON, err := storedKeysJSON(retained)
		if err != nil {
			return err
		}
		if err := putRingOn(tx, next, id); err != nil {
			return err
		}
		if err := putSettingOn(tx, settingShareRetainedKeys, retainedJSON); err != nil {
			return err
		}
		return putSettingOn(tx, settingChannelEnforce, "true")
	}); err != nil {
		return false, err
	}
	if !turnedOn {
		return false, nil
	}
	k.mu.Lock()
	k.keys, k.activeID, k.shareOnly = next, id, retained
	k.mu.Unlock()
	return true, nil
}

// disableChannelEnforce also drops the first-run mark: an `off` on a new
// station that never turned on must not be undone by the next browser join.
// It turns the console page off with it.
func disableChannelEnforce(d *DAL) (page consolePageTurnedOff, err error) {
	err = d.inTx(func(tx *writeTx) error {
		if err := deleteSettingOn(tx, settingChannelAutoEnforce); err != nil {
			return err
		}
		if page, err = turnConsolePageOffOn(tx); err != nil {
			return err
		}
		return putSettingOn(tx, settingChannelEnforce, "false")
	})
	return page, err
}

// followStoredRing takes the ring from the database when its signing key is
// not the one in memory. writeMu is held across the read and the swap so that
// memory follows the database in commit order: a reload landing between a
// rotate's commit and its swap would otherwise be overwritten by the older ring.
func (k *keyring) followStoredRing(d *DAL) (bool, error) {
	stored, err := d.GetSetting(settingJWTActiveKeyID)
	if err != nil || stored == nil || *stored == k.activeKeyID() {
		return false, err
	}
	k.writeMu.Lock()
	defer k.writeMu.Unlock()
	fresh, err := loadKeyring(d, nil)
	if err != nil {
		return false, err
	}
	fresh.mu.RLock()
	keys, active, retained := fresh.keys, fresh.activeID, fresh.shareOnly
	fresh.mu.RUnlock()
	k.mu.Lock()
	defer k.mu.Unlock()
	if len(keys) == 0 || active == k.activeID {
		return false, nil
	}
	k.keys, k.activeID, k.shareOnly = keys, active, retained
	return true, nil
}

func readChannelEnforce(d *DAL) (bool, error) {
	v, err := d.GetSetting(settingChannelEnforce)
	if err != nil {
		return false, err
	}
	return v != nil && *v == "true", nil
}

type channelEnforceState struct {
	dal  *DAL
	keys *keyring
	// kickDirect cuts every live event stream that did not come through the
	// channel; nil when no hub is bound.
	kickDirect func()
	recheck    time.Duration
	// Follows the host CLI at the same recheck.
	consolePageKeys *consolePageKeyWatch

	mu     txguard.Mutex
	on     bool
	readAt time.Time

	cutMu  txguard.Mutex
	cutFor string
}

func newChannelEnforceState(d *DAL, keys *keyring, kickDirect func()) *channelEnforceState {
	return &channelEnforceState{dal: d, keys: keys, kickDirect: kickDirect, recheck: channelEnforceRecheck,
		consolePageKeys: &consolePageKeyWatch{dal: d, known: map[string]bool{}}}
}

func (e *channelEnforceState) enabled() bool {
	e.mu.Lock()
	on, readAt := e.on, e.readAt
	e.mu.Unlock()
	if !readAt.IsZero() && time.Since(readAt) < e.recheck {
		return on
	}
	next, err := readChannelEnforce(e.dal)
	if err != nil {
		// Keep the last known answer: a read failure must neither open a station
		// that was closed nor close one that was open.
		return on
	}
	reloaded := false
	if e.keys != nil {
		// A host-CLI `off` then `on` between two reads replaces the ring while
		// this process saw enforce on throughout (and an `on` then `off` leaves
		// a new ring under a switch it never saw on): compare the signing key,
		// not the switch.
		if reloaded, err = e.keys.followStoredRing(e.dal); err != nil {
			log.Printf("[channel] enforce mode: reload signing keys: %v", err)
		}
	}
	e.set(next)
	if next && (!on || reloaded) {
		e.cutDirectStreams()
	}
	e.consolePageKeys.sync()
	return next
}

// turnedOn is the API switch's half of enabled(): the ring is already swapped
// in memory.
func (e *channelEnforceState) turnedOn() {
	e.set(true)
	e.cutDirectStreams()
}

// Runs after set(true): an event stream that connects after this sees enforce
// on at its own check (HandleEventsApiEventsGet) and is refused there.
// Every turn-on writes a new signing key, and the API switch and a concurrent
// recheck can both see the same one: the cut happens once per key.
func (e *channelEnforceState) cutDirectStreams() {
	key := ""
	if e.keys != nil {
		key = e.keys.activeKeyID()
	}
	e.cutMu.Lock()
	if key != "" && key == e.cutFor {
		e.cutMu.Unlock()
		return
	}
	e.cutFor = key
	if e.kickDirect != nil {
		e.kickDirect()
	}
	e.cutMu.Unlock()
}

func (e *channelEnforceState) set(on bool) {
	e.mu.Lock()
	e.on, e.readAt = on, time.Now()
	e.mu.Unlock()
}

// directAllowedUnderEnforce is the complete list of what a direct (not
// through the channel) request may still reach while enforce mode is on:
// public reads (probes, binaries, console files, the channel entry itself),
// or requests that carry their own proof (share sig, webhook secret, an AI
// tool's code or token, the token of its one-hour file link, first-run claim
// code, the password join's OPAQUE messages).
// ⚠️ Every GET outside /api/ passes: a credentialed route added outside /api/
// would be reachable directly under enforce mode. GET /mcp/file/{token} is, on
// purpose: the Owner opens it wherever the AI tool runs.
func directAllowedUnderEnforce(r *http.Request) bool {
	p := r.URL.Path
	switch r.Method + " " + p {
	case "GET /api/channel",
		"GET /health", "GET /version", "GET /api/health", "GET /api/version",
		"GET /api/warden/binary", "GET /api/agent/binary", "GET " + shared.BinariesSignaturePath,
		// A new machine has no key yet, so it cannot fetch this through the channel.
		"GET /install-machine.sh",
		"POST /in",
		"GET /api/auth/status", "POST /api/auth/activate",
		// Password join (OPAQUE): they carry OPAQUE messages and a payload sealed
		// under the session key, never the password.
		"POST /api/channel/join/start", "POST /api/channel/join/finish":
		return true
	}
	if r.Method == http.MethodPost {
		return isMcpToolPath(p)
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	if isShareSigPath(p) {
		// Only the anonymous signature read; the same route with a bearer token is
		// an ordinary credentialed request.
		return extractToken(r) == "" && r.URL.Query().Get("sig") != ""
	}
	// The console's static files (index.html, /assets/*, sw.js, wasm). The old
	// install script is NOT on the list: its claim code would cross the relay
	// readable, and it checks no server key.
	return !strings.HasPrefix(p, "/api/") && p != "/install.sh"
}

// isMcpToolPath: the POSTs an AI tool makes from its own servers, which cannot
// join the channel. The owner's Allow is under /api/ and is not one of them.
func isMcpToolPath(p string) bool {
	return p == "/mcp" || p == "/oauth/register" || p == "/oauth/token"
}

func isShareSigPath(p string) bool {
	if p == "/api/diff" {
		return true
	}
	rest, ok := strings.CutPrefix(p, "/api/chat/attachment/")
	return ok && rest != "" && !strings.Contains(rest, "/")
}

func channelEnforceGate(st *channelEnforceState, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Asked first, for every request: on a station whose traffic all comes
		// through the channel this is what notices the host CLI.
		on := st.enabled()
		_, joining := channelJoinPeerFrom(r)
		if !on || requestViaChannel(r) || joining || directAllowedUnderEnforce(r) {
			next.ServeHTTP(w, r)
			return
		}
		status := http.StatusForbidden
		if r.URL.Path == "/api/events" {
			// Every released ocagent listen ends itself only on 409; anything else
			// makes an old listener retry forever.
			status = http.StatusConflict
		}
		writeChannelRequired(w, status)
	})
}

func writeChannelRequired(w http.ResponseWriter, status int) {
	w.Header().Set(channelRequiredHeader, "1")
	writeJSON(w, status, map[string]map[string]string{
		"error": {"code": channelRequiredCode, "message": channelRequiredMsg},
	})
}

func (s *apiServer) channelEnforceOn() bool {
	if s.channelEnforce != nil {
		return s.channelEnforce.enabled()
	}
	on, _ := readChannelEnforce(s.dal)
	return on
}

// channelRestartGrace bounds how long after a start the station waits to see
// members reconnect before it trusts "not online" to mean "nothing to move":
// well above ocagent listen's 15 s reconnect cap.
const channelRestartGrace = 2 * time.Minute

// channelMigration is what keeps the station from enforce mode.
type channelMigration struct {
	machines      []channelUnmigratedMachineDTO
	members       []channelUnmigratedMemberDTO
	machineStates []channelMachineStateDTO
	// unseenSinceStart: members that should be online but this process has not
	// seen since it started, within channelRestartGrace of the start. Not on
	// the status wire; turning enforce on (API and automatic) waits for them.
	unseenSinceStart []channelUnmigratedMemberDTO
	unseenUntil      time.Time
}

func (m channelMigration) complete() bool { return len(m.machines) == 0 && len(m.members) == 0 }

func (s *apiServer) channelMigrationState() (channelMigration, error) {
	out := channelMigration{
		machines:      []channelUnmigratedMachineDTO{},
		members:       []channelUnmigratedMemberDTO{},
		machineStates: []channelMachineStateDTO{},
	}
	members, err := s.dal.ListMembers()
	if err != nil {
		return out, err
	}
	names, err := s.dal.MachineDisplayNames()
	if err != nil {
		return out, err
	}
	sort.Slice(members, func(i, j int) bool { return members[i].ID < members[j].ID })
	for _, m := range members {
		if m.RosterStatus != RosterStatusActive {
			continue
		}
		if m.Kind == machineKind {
			state, err := s.dal.machineChannelState(m.ID)
			if err != nil {
				return out, err
			}
			out.machineStates = append(out.machineStates, channelMachineStateDTO{MachineID: m.ID, State: state})
			// A machine whose warden never connected has nothing to move: its first
			// install is an install command, and that joins it.
			if state == channelMachineConflict || state == channelMachineRevoked || (state == channelMachineNotJoined && wardenEverConnected(m)) {
				name := names[m.ID]
				if name == "" {
					name = m.Name
				}
				out.machines = append(out.machines, channelUnmigratedMachineDTO{MachineID: m.ID, Name: name, Reason: state})
			}
			continue
		}
		// A member being stopped is on its way out, not something to move.
		if m.DesiredState != DesiredStateOnline {
			continue
		}
		if s.memberOnLegacyConnection(m.ID) {
			out.members = append(out.members, channelUnmigratedMemberDTO{MemberID: m.ID, Name: m.Name})
		} else if until, unseen := s.memberUnseenSinceStart(m.ID); unseen {
			out.unseenSinceStart = append(out.unseenSinceStart, channelUnmigratedMemberDTO{MemberID: m.ID, Name: m.Name})
			out.unseenUntil = until
		}
	}
	return out, nil
}

// wardenEverConnected: session_boot_ts is stamped on a warden's first event
// stream and never cleared for a warden; token_key_id came later, so a machine
// last seen before it was added has only the anchor.
func wardenEverConnected(m Member) bool {
	return m.TokenKeyID != "" || m.SessionBootTS > 0
}

// memberUnseenSinceStart: the transport observation lives in process memory,
// so right after a start a member on the old connection reads as offline, not
// as unmoved, until it reconnects.
func (s *apiServer) memberUnseenSinceStart(memberID string) (time.Time, bool) {
	until := s.channelStartedAt.Add(s.channelRestartGrace)
	if s.channelStartedAt.IsZero() || !time.Now().Before(until) {
		return time.Time{}, false
	}
	obs, ok := lastTransportOf(memberID)
	return until, !ok || obs.At.Before(s.channelStartedAt)
}

func (s *apiServer) channelStatus() (channelStatusDTO, error) {
	out := channelStatusDTO{
		Enforce:          s.channelEnforceOn(),
		ChannelAvailable: s.channelID != nil,
	}
	mig, err := s.channelMigrationState()
	if err != nil {
		return out, err
	}
	out.MigrationComplete = mig.complete()
	out.UnmigratedMachines, out.UnmigratedMembers, out.Machines = mig.machines, mig.members, mig.machineStates
	page, err := readConsolePage(s.dal.rdb)
	if isUnreadableSetting(err) {
		// Shown off, which is how every other reader treats it: the console then
		// offers to save it again.
		log.Printf("[channel] WARN: console page shown as off: %v", err)
	} else if err != nil {
		return out, err
	}
	out.ConsolePage = page.dto()
	if !out.Enforce {
		pending, err := s.dal.GetSetting(settingChannelAutoEnforce)
		if err != nil {
			return out, err
		}
		out.AutoEnforcePending = pending != nil && *pending == "true"
	}
	return out, nil
}

func (s *apiServer) memberOnLegacyConnection(memberID string) bool {
	if s.hub == nil || !s.hub.IsOnline(memberID) {
		return false
	}
	obs, ok := lastTransportOf(memberID)
	return ok && !obs.ViaChannel
}

func (s *apiServer) HandleChannelStatusApiChannelStatusGet(w http.ResponseWriter, r *http.Request) {
	st, err := s.channelStatus()
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *apiServer) HandleChannelEnforceApiChannelEnforcePost(w http.ResponseWriter, r *http.Request) {
	if !requestViaChannel(r) {
		writeError(w, http.StatusConflict, "turn enforce mode on from a browser that has joined the encrypted channel, "+
			"or on the server host with `ocserverd channel-enforce on`: from a direct connection it would lock this browser out")
		return
	}
	// Already on: no token, since the caller's still verifies and one per press
	// would renew an owner session without a password.
	if s.channelEnforceOn() {
		writeJSON(w, http.StatusOK, channelEnforceResultDTO{Enforce: true})
		return
	}
	var body ChannelEnforceDTO
	if !decodeJSONBodyRequired(w, r, &body, "current_password") {
		return
	}
	mig, err := s.channelMigrationState()
	if err != nil {
		internalError(w, err)
		return
	}
	if !mig.complete() {
		writeError(w, http.StatusConflict, channelMigrationIncompleteMsg(mig))
		return
	}
	if s.passwordJoinDisabled() {
		writeError(w, http.StatusConflict, channelEnforcePasswordJoinDisabledMsg)
		return
	}
	if len(mig.unseenSinceStart) > 0 {
		writeError(w, http.StatusConflict, channelUnseenSinceStartMsg(mig))
		return
	}
	// Held until enforce mode is on: a password change in between would leave
	// a record made from the old password.
	s.settingsWriteMu.Lock()
	defer s.settingsWriteMu.Unlock()
	password := strOrEmpty(body.CurrentPassword)
	if s.passwordHash == "" || !verifyPassword(password, s.passwordHash) {
		writeError(w, http.StatusUnauthorized, "invalid password")
		return
	}
	if err := s.storeOpaqueRecord(password, s.passwordHash); err != nil {
		log.Printf("[channel] enforce mode not turned on: could not store the password-join record: %v", err)
		writeError(w, http.StatusInternalServerError, channelEnforceRecordFailedMsg+err.Error())
		return
	}
	turnedOn, err := s.keys.enableChannelEnforce(s.dal)
	if err != nil {
		internalError(w, err)
		return
	}
	if !turnedOn {
		writeJSON(w, http.StatusOK, channelEnforceResultDTO{Enforce: true})
		return
	}
	if s.channelEnforce != nil {
		s.channelEnforce.turnedOn()
	}
	token, ttl, err := s.freshOwnerToken(r)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelEnforceResultDTO{Enforce: true, Token: token, ExpiresIn: ttl})
}

// autoEnforceOnFirstBrowser turns enforce mode on for a station set up by
// this version's first-run activation, once a joined browser presents its key
// through the channel and nothing else is left on a direct connection. true:
// it turned it on now.
func (s *apiServer) autoEnforceOnFirstBrowser() (bool, error) {
	if s.channelEnforceOn() {
		return false, nil
	}
	s.channelAutoEnforceMu.Lock()
	defer s.channelAutoEnforceMu.Unlock()
	pending, err := s.dal.GetSetting(settingChannelAutoEnforce)
	if err != nil || pending == nil || *pending != "true" {
		return false, err
	}
	mig, err := s.channelMigrationState()
	if err != nil {
		return false, err
	}
	if !mig.complete() {
		log.Printf("[channel] enforce mode not turned on by itself yet: %s", channelMigrationIncompleteMsg(mig))
		return false, nil
	}
	if len(mig.unseenSinceStart) > 0 {
		log.Printf("[channel] enforce mode not turned on by itself yet: %s", channelUnseenSinceStartMsg(mig))
		return false, nil
	}
	turnedOn, err := s.keys.enableChannelEnforce(s.dal)
	if err != nil || !turnedOn {
		return false, err
	}
	if s.channelEnforce != nil {
		s.channelEnforce.turnedOn()
	}
	log.Printf("[channel] enforce mode turned on by itself: this new station's first browser joined the encrypted channel")
	return true, nil
}

func channelMigrationIncompleteMsg(mig channelMigration) string {
	var parts []string
	if len(mig.machines) > 0 {
		names := make([]string, 0, len(mig.machines))
		for _, m := range mig.machines {
			names = append(names, m.Name+" ("+m.MachineID+", "+channelMachineReasonText(m.Reason)+")")
		}
		parts = append(parts, "machines that have not joined: "+strings.Join(names, ", "))
	}
	if len(mig.members) > 0 {
		names := make([]string, 0, len(mig.members))
		for _, m := range mig.members {
			names = append(names, m.Name+" ("+m.MemberID+")")
		}
		parts = append(parts, "members still on the old direct connection: "+strings.Join(names, ", "))
	}
	return "enforce mode can be turned on once everything has moved to the encrypted channel; not yet: " +
		strings.Join(parts, "; ")
}

func channelUnseenSinceStartMsg(mig channelMigration) string {
	names := make([]string, 0, len(mig.unseenSinceStart))
	for _, m := range mig.unseenSinceStart {
		names = append(names, m.Name+" ("+m.MemberID+")")
	}
	wait := time.Until(mig.unseenUntil).Round(time.Second)
	if wait < time.Second {
		wait = time.Second
	}
	return "the server has just started and has not seen these members reconnect yet, so it cannot tell whether they have " +
		"moved to the encrypted channel: " + strings.Join(names, ", ") + "; try again once they are online, or in " + wait.String()
}

func channelMachineReasonText(reason string) string {
	switch reason {
	case channelMachineConflict:
		return "key conflict"
	case channelMachineRevoked:
		return "key revoked"
	}
	return "not joined"
}

const channelEnforceAlreadyOnLine = "[ocserverd] channel-enforce: already on — nothing changed: the signing key stays and every credential keeps working " +
	"(to make every credential issued so far stop working, run `ocserverd channel-enforce off` and then `ocserverd channel-enforce on`)"

const (
	channelEnforceNoPasswordRecordLine = "[ocserverd] WARN: new browsers cannot join with the password yet. If you reset it with `ocserverd set-password` " +
		"and have not restarted the server since, restart it first: until then the new password does not sign in. Sign out and sign in with the password once " +
		"in a browser that has already joined. If none has, run `ocserverd channel-enforce off`, sign in with the password, then turn enforce mode on again"
	channelEnforceNoPasswordKeysLine = "[ocserverd] WARN: new browsers cannot join with the password: " + channelIdentityFileName + " or " + channelOpaqueKeyFileName +
		" beside the database is missing or unreadable, and signing in does not fix that. If you have a copy of the file, put it back " +
		"before you restart the server: restarted without a usable " + channelIdentityFileName + ", it turns the encrypted channel off, and then " +
		"nothing gets in until you run `ocserverd channel-enforce off` (Troubleshooting and FAQ › Encrypted channel in the user guide " +
		"says what to do without a copy)"
)

const channelEnforceHelp = `usage: ocserverd channel-enforce [on | off]
  (no argument)  show whether enforce mode is on, and the fingerprint of the
                 server's encrypted-channel key (compare it with what a browser
                 or machine reports when it refuses the server)
  on             accept only the encrypted channel: every credential issued before
                 now stops working and non-channel connections, including open
                 event streams, are refused (share links keep working). Unlike the
                 console, it does not wait until every machine and member has
                 moved to the channel, and it asks for no password: it
                 prints what it cuts off, and what to do when new browsers
                 cannot join with the password yet. When enforce mode is
                 already on it changes nothing
  off            accept old direct connections again; credentials that stopped
                 working when it was turned on stay invalid, and a new station
                 no longer turns enforce mode on by itself when a browser joins.
                 The console page on another web address is turned off too, and
                 the browsers that joined from it are signed out and their
                 keys revoked; other browsers, members and machines stay
                 signed in
                 (only here, not in the console)
on and off return once the running server follows the new setting, normally
after about 2 seconds. When no server answers they return at once, and the
setting applies at the next start. Without the station's config file they do
not know its port: they wait those 2 seconds and check nothing. They exit with
3 when the setting is stored but the server does not follow it within 10
seconds.
Like every ocserverd subcommand it acts on the station it is installed in:
~/.officraft-lab/bin/ocserverd acts on the station "lab". Set OC_CONFIG to a
configuration file to choose another station. The first line of the output names
the station.`

// cmdChannelEnforce: the host-side switch. `on` writes what the API writes; the
// running serve picks it up at its next recheck, which on and off wait for.
// `off` exists only here. Exit codes: 0 = done, 1 = fatal, 2 = bad arguments,
// 3 = stored, but the running server did not follow in time.
func cmdChannelEnforce(args []string, env func(string) string, out io.Writer) int {
	action := "status"
	switch {
	case len(args) == 0:
	case len(args) == 1 && (args[0] == "on" || args[0] == "off"):
		action = args[0]
	case len(args) == 1 && (args[0] == "--help" || args[0] == "-h" || args[0] == "help"):
		fmt.Fprintln(out, channelEnforceHelp)
		return 0
	default:
		fmt.Fprintln(out, "[ocserverd] usage: ocserverd channel-enforce [on | off]")
		return 2
	}
	d, auth, cfg, done, rc := openStationDAL("channel-enforce", env, out)
	defer done()
	if rc != 0 {
		return rc
	}
	switch action {
	case "on":
		kr, err := loadKeyring(d, auth.secret)
		if err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: load signing keys: %v\n", err)
			return 1
		}
		turnedOn, err := kr.enableChannelEnforce(d)
		if err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: turn enforce mode on: %v\n", err)
			return 1
		}
		if !turnedOn {
			fmt.Fprintln(out, channelEnforceAlreadyOnLine)
			return waitForServeToFollowEnforce(cfg.Server, true, out)
		}
		fmt.Fprintln(out, "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)")
		if err := printChannelCutOff(d, out); err != nil {
			fmt.Fprintf(out, "[ocserverd] WARN: could not list the machines that are cut off: %v\n", err)
		}
		warnPasswordJoinNotReady(d, auth.passwordHash, out)
		return waitForServeToFollowEnforce(cfg.Server, true, out)
	case "off":
		page, err := disableChannelEnforce(d)
		if err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: turn enforce mode off: %v\n", err)
			return 1
		}
		fmt.Fprintln(out, "[ocserverd] channel-enforce: off — direct connections are accepted again alongside the encrypted channel")
		printConsolePageTurnedOff(page, out)
		return waitForServeToFollowEnforce(cfg.Server, false, out)
	}
	on, err := readChannelEnforce(d)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: read %s: %v\n", settingChannelEnforce, err)
		return 1
	}
	state := "off"
	if on {
		state = "on"
	}
	fmt.Fprintf(out, "[ocserverd] channel-enforce: %s\n", state)
	fmt.Fprintf(out, "[ocserverd] channel-enforce: %s\n", serverKeyFingerprintLine(d))
	return 0
}

func printConsolePageTurnedOff(off consolePageTurnedOff, out io.Writer) {
	if off.pageUnreadable {
		fmt.Fprintln(out, "[ocserverd] WARN: the console page setting ("+settingConsolePage+") was damaged; the page is now off")
	}
	switch {
	case off.page.Enabled:
		fmt.Fprintf(out, "[ocserverd] channel-enforce: the console page %s is turned off too, and the %d browser key(s) that joined from it are revoked, which signs those browsers out; "+
			"browsers that joined at the station's own address keep their keys and stay signed in\n", off.page.URL, off.revoked)
	case off.revoked > 0:
		fmt.Fprintf(out, "[ocserverd] channel-enforce: the %d browser key(s) that joined from the console page are revoked, which signs those browsers out; "+
			"browsers that joined at the station's own address keep their keys and stay signed in\n", off.revoked)
	}
	if off.keysUnreadable {
		fmt.Fprintln(out, "[ocserverd] WARN: "+consolePageKeysUnreadableMsg)
	}
}

func warnPasswordJoinNotReady(d *DAL, phc string, out io.Writer) {
	_, err := opaqueKeyMaterialOnHost(d)
	switch {
	case phc == "" && (err == nil || errors.Is(err, fs.ErrNotExist)):
		// A new station: its first start makes the key files, and the first-run
		// page, reachable under enforce mode, makes the record as it sets the
		// password.
	case err != nil:
		fmt.Fprintln(out, channelEnforceNoPasswordKeysLine)
	case !passwordJoinReadyOnHost(d, phc):
		fmt.Fprintln(out, channelEnforceNoPasswordRecordLine)
	}
}

func serverKeyFingerprintLine(d *DAL) string {
	dbPath, err := d.filePath()
	if err != nil {
		return "server key fingerprint: unknown (" + err.Error() + ")"
	}
	path := channelIdentityPathFor(dbPath)
	raw, err := readOwnerOnlyFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "server key fingerprint: none — " + path + " is not there; the server creates it when it starts while no machine or browser has joined"
	}
	if err != nil {
		return "server key fingerprint: unreadable — " + err.Error()
	}
	id, err := parseChannelIdentity(raw)
	if err != nil {
		return "server key fingerprint: unreadable — " + path + ": " + err.Error()
	}
	return "server key fingerprint (SHA-256): " + channelKeyFingerprint(id.spki)
}

// filePath is the main database file, from SQLite itself.
func (d *DAL) filePath() (string, error) {
	var seq int
	var name, file string
	if err := d.rdb.QueryRow(`PRAGMA database_list`).Scan(&seq, &name, &file); err != nil {
		return "", err
	}
	return file, nil
}

// printChannelCutOff lists, from the database, the machines that cannot reach
// the station under enforce mode and the members placed on them. Who else is
// still on a direct connection only the running serve sees.
func printChannelCutOff(d *DAL, out io.Writer) error {
	members, err := d.ListMembers()
	if err != nil {
		return err
	}
	names, err := d.MachineDisplayNames()
	if err != nil {
		return err
	}
	sort.Slice(members, func(i, j int) bool { return members[i].ID < members[j].ID })
	cut := map[string]string{}
	var machineLines, memberLines []string
	for _, m := range members {
		if m.RosterStatus != RosterStatusActive || m.Kind != machineKind {
			continue
		}
		state, err := d.machineChannelState(m.ID)
		if err != nil {
			return err
		}
		if state == channelMachineJoined || (state == channelMachineNotJoined && !wardenEverConnected(m)) {
			continue
		}
		name := names[m.ID]
		if name == "" {
			name = m.Name
		}
		cut[m.ID] = channelMachineLabel(name, m.ID)
		machineLines = append(machineLines, "[ocserverd]   "+cut[m.ID]+": "+channelMachineReasonText(state))
	}
	for _, m := range members {
		if m.RosterStatus != RosterStatusActive || m.Kind == machineKind || m.DesiredState != DesiredStateOnline {
			continue
		}
		machine := m.DesiredMachineID
		if machine == "" {
			machine = m.LastMachineID
		}
		if label, ok := cut[machine]; ok {
			memberLines = append(memberLines, "[ocserverd]   "+m.Name+" ("+m.ID+"), on "+label)
		}
	}
	if len(machineLines) > 0 {
		fmt.Fprintln(out, "[ocserverd] channel-enforce: these machines have not joined the encrypted channel and are cut off until they are installed again with a new install command (Monitor › Machines, Install in the machine's menu, Reinstall while it is online):")
		fmt.Fprintln(out, strings.Join(machineLines, "\n"))
	}
	if len(memberLines) > 0 {
		fmt.Fprintln(out, "[ocserverd] channel-enforce: these members run on them and are cut off with them:")
		fmt.Fprintln(out, strings.Join(memberLines, "\n"))
	}
	fmt.Fprintln(out, "[ocserverd] channel-enforce: any other member still connected the old direct way is cut off too (the console lists them under the avatar menu › End-to-end protection › Channel encryption before it is turned on); one whose machine has joined is started again through the encrypted channel by the server within a few minutes, and one whose machine has not joined stays offline until that machine is installed again")
	return nil
}
