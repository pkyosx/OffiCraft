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
)

const (
	// Turned ON by the owner (POST /api/channel/enforce) or the host CLI; turned
	// OFF only by the host CLI. 🔴 Keep it out of GET/PATCH /api/settings: a page
	// served to the browser could otherwise switch the protection off.
	settingChannelEnforce = "transport.channel_enforce"
	// Written by the first-run activation only, so a station upgraded from an
	// earlier version never has it: enforce mode turns on by itself once, when
	// the first browser joins (api_channel_browser_key.go). Every turn-on
	// deletes it, so `channel-enforce off` afterwards stays off.
	settingChannelAutoEnforce = "transport.channel_auto_enforce"
	// Keys dropped from the token ring when enforce mode was turned on, kept so
	// share links signed under them keep verifying.
	settingShareRetainedKeys = "auth.share_retained_keys"

	// A running serve follows the host CLI within this long; the API switch
	// updates the cache at once.
	channelEnforceRecheck = 2 * time.Second

	channelRequiredCode = "channel_required"
	channelRequiredMsg  = "this station only accepts requests through the encrypted channel"
	// channelRequiredCode is registered under beyond_status in
	// docs/design/api-error-envelope.codes.json, the closed code vocabulary.
	// The header marks the refusal on any status, as X-OC-Auth-Refusal does for
	// the superseded agent.
	channelRequiredHeader = "X-OC-Channel-Required"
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
func (k *keyring) enableChannelEnforce(d *DAL) error {
	key, err := newSigningKeyBytes()
	if err != nil {
		return err
	}
	id, err := newKeyID()
	if err != nil {
		return err
	}
	k.writeMu.Lock()
	defer k.writeMu.Unlock()
	next := []signingKey{{ID: id, Key: key, CreatedTS: nowSecs()}}
	// Taken before the transaction: no lock may be taken while holding it.
	inMemory := k.stored()
	var retained []signingKey
	if err := d.inTx(func(tx *writeTx) error {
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
		if err := deleteSettingOn(tx, settingChannelAutoEnforce); err != nil {
			return err
		}
		return putSettingOn(tx, settingChannelEnforce, "true")
	}); err != nil {
		return err
	}
	k.mu.Lock()
	k.keys, k.activeID, k.shareOnly = next, id, retained
	k.mu.Unlock()
	return nil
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

	mu     txguard.Mutex
	on     bool
	readAt time.Time

	cutMu  txguard.Mutex
	cutFor string
}

func newChannelEnforceState(d *DAL, keys *keyring, kickDirect func()) *channelEnforceState {
	return &channelEnforceState{dal: d, keys: keys, kickDirect: kickDirect, recheck: channelEnforceRecheck}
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
		// Every host-CLI `on` replaces the ring in the database, also when this
		// process already saw enforce on, or never saw it on before an `off`:
		// compare the signing key, not the switch.
		if reloaded, err = e.keys.followStoredRing(e.dal); err != nil {
			log.Printf("[channel] enforce mode: reload signing keys: %v", err)
		}
	}
	e.set(next)
	if next && (!on || reloaded) {
		e.cutDirectStreams()
	}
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
// or requests that carry their own proof (share sig, webhook secret, first-run
// claim code, the password join's OPAQUE messages).
// ⚠️ Every GET outside /api/ passes: a credentialed route added outside /api/
// would be reachable directly under enforce mode.
func directAllowedUnderEnforce(r *http.Request) bool {
	p := r.URL.Path
	switch r.Method + " " + p {
	case "GET /api/channel",
		"GET /health", "GET /version", "GET /api/health", "GET /api/version",
		"GET /api/warden/binary", "GET /api/agent/binary",
		"POST /in",
		"GET /api/auth/status", "POST /api/auth/activate",
		// Password join (OPAQUE): they carry OPAQUE messages and a payload sealed
		// under the session key, never the password.
		"POST /api/channel/join/start", "POST /api/channel/join/finish":
		return true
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
	// install script is NOT on the list: it has no hash pinning.
	return !strings.HasPrefix(p, "/api/") && p != "/install.sh"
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

// channelMigration is what keeps the station from enforce mode.
type channelMigration struct {
	machines      []channelUnmigratedMachineDTO
	members       []channelUnmigratedMemberDTO
	machineStates []channelMachineStateDTO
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
			if state == channelMachineConflict || (state == channelMachineNotJoined && m.TokenKeyID != "") {
				name := names[m.ID]
				if name == "" {
					name = m.Name
				}
				out.machines = append(out.machines, channelUnmigratedMachineDTO{MachineID: m.ID, Name: name, Reason: state})
			}
			continue
		}
		// A member being stopped is on its way out, not something to move.
		if m.DesiredState == DesiredStateOnline && s.memberOnLegacyConnection(m.ID) {
			out.members = append(out.members, channelUnmigratedMemberDTO{MemberID: m.ID, Name: m.Name})
		}
	}
	return out, nil
}

func (s *apiServer) channelStatus(owner bool) (channelStatusDTO, error) {
	out := channelStatusDTO{
		Enforce:          s.channelEnforceOn(),
		ChannelAvailable: s.channelID != nil,
		PendingBrowsers:  []channelPendingBrowserDTO{},
	}
	mig, err := s.channelMigrationState()
	if err != nil {
		return out, err
	}
	out.MigrationComplete = mig.complete()
	out.UnmigratedMachines, out.UnmigratedMembers, out.Machines = mig.machines, mig.members, mig.machineStates
	if !owner {
		return out, nil
	}
	if err := s.dal.expirePendingBrowserKeys(channelJoinCutoff()); err != nil {
		return out, err
	}
	pending, err := s.dal.ListPendingBrowserKeys()
	if err != nil {
		return out, err
	}
	for _, k := range pending {
		out.PendingBrowsers = append(out.PendingBrowsers, channelPendingBrowserDTO{
			KeyID: k.ID, Label: k.Label, ConfirmationCode: s.joinCodeFor(k.ID),
		})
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
	st, err := s.channelStatus(s.callerIsOwner(r))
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
	mig, err := s.channelMigrationState()
	if err != nil {
		internalError(w, err)
		return
	}
	if !mig.complete() {
		writeError(w, http.StatusConflict, channelMigrationIncompleteMsg(mig))
		return
	}
	if err := s.keys.enableChannelEnforce(s.dal); err != nil {
		internalError(w, err)
		return
	}
	if s.channelEnforce != nil {
		s.channelEnforce.turnedOn()
	}
	token, ttl, err := s.freshOwnerToken()
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelEnforceResultDTO{Enforce: true, Token: token, ExpiresIn: ttl})
}

// freshOwnerToken is the credential handed back to the browser whose request
// turned enforce mode on: every token it held stopped verifying.
func (s *apiServer) freshOwnerToken() (string, int64, error) {
	ttl := s.ownerTokenTTLValue()
	token, err := mintJWT(wireOwnerID, "owner", ttl, s.keys.signingSecret(), time.Now().Unix(), "")
	return token, ttl, err
}

// autoEnforceOnFirstBrowser turns enforce mode on for a station set up by
// this version's first-run activation, once a browser has joined and nothing
// else is left on a direct connection. true: it turned it on now.
func (s *apiServer) autoEnforceOnFirstBrowser() (bool, error) {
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
	if err := s.keys.enableChannelEnforce(s.dal); err != nil {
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

func channelMachineReasonText(reason string) string {
	if reason == channelMachineConflict {
		return "key conflict"
	}
	return "not joined"
}

func (s *apiServer) HandleChannelKeyRejectApiChannelKeysKeyIdRejectPost(w http.ResponseWriter, r *http.Request, keyId string) {
	k, err := s.dal.GetChannelClientKey(keyId)
	if err != nil {
		internalError(w, err)
		return
	}
	if k == nil {
		writeError(w, http.StatusNotFound, "no channel client key "+keyId)
		return
	}
	notPending := "only a browser waiting for approval can be rejected; this key is " + k.Kind + ", " + k.Status
	if k.Kind != channelKeyKindBrowser || k.Status != channelKeyStatusPending {
		writeError(w, http.StatusConflict, notPending)
		return
	}
	rejected, err := s.dal.rejectPendingBrowserKey(keyId)
	if err != nil {
		internalError(w, err)
		return
	}
	if !rejected {
		writeError(w, http.StatusConflict, "this browser is no longer waiting for approval; reload the list")
		return
	}
	log.Printf("[channel] browser key %s rejected", keyId)
	s.HandleChannelStatusApiChannelStatusGet(w, r)
}

const channelEnforceHelp = `usage: ocserverd channel-enforce [on | off]
  (no argument)  show whether enforce mode is on, and the fingerprint of the
                 server's encrypted-channel key (compare it with what a browser
                 or machine reports when it refuses the server)
  on             accept only the encrypted channel: every credential issued before
                 now stops working and non-channel connections, including open
                 event streams, are refused (share links keep working). Unlike the
                 console, it does not wait until every machine and member has
                 moved to the channel: it prints what it cuts off
  off            accept old direct connections again; credentials that stopped
                 working when it was turned on stay invalid (only here, not in the console)
Like every ocserverd subcommand it acts on the station whose configuration it
reads: $OC_CONFIG, or ./oc.toml when unset. On a host with several stations, set
OC_CONFIG to this station's configuration file.`

// cmdChannelEnforce: the host-side switch. `on` writes what the API writes; the
// running serve picks it up at its next recheck. `off` exists only here.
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
	d, auth, done, rc := openAuthDAL("channel-enforce", env, out)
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
		if err := kr.enableChannelEnforce(d); err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: turn enforce mode on: %v\n", err)
			return 1
		}
		fmt.Fprintln(out, "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)")
		if err := printChannelCutOff(d, out); err != nil {
			fmt.Fprintf(out, "[ocserverd] WARN: could not list the machines that are cut off: %v\n", err)
		}
		return 0
	case "off":
		if err := d.PutSetting(settingChannelEnforce, "false"); err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: turn enforce mode off: %v\n", err)
			return 1
		}
		fmt.Fprintln(out, "[ocserverd] channel-enforce: off — direct connections are accepted again alongside the encrypted channel")
		return 0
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
		if state == channelMachineJoined || (state == channelMachineNotJoined && m.TokenKeyID == "") {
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
		fmt.Fprintln(out, "[ocserverd] channel-enforce: these machines have not joined the encrypted channel and are cut off until they are installed again with a new install command (Monitor › Machines › Install):")
		fmt.Fprintln(out, strings.Join(machineLines, "\n"))
	}
	if len(memberLines) > 0 {
		fmt.Fprintln(out, "[ocserverd] channel-enforce: these members run on them and are cut off with them:")
		fmt.Fprintln(out, strings.Join(memberLines, "\n"))
	}
	fmt.Fprintln(out, "[ocserverd] channel-enforce: any other member still connected the old direct way is cut off too (the console lists them under Account security › Encrypted channel before it is turned on); a member started again on a machine that has joined connects through the encrypted channel")
	return nil
}
