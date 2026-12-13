package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"ocserverd/txguard"
)

const (
	// Turned ON by the owner (POST /api/channel/enforce) or the host CLI; turned
	// OFF only by the host CLI. 🔴 Keep it out of GET/PATCH /api/settings: a page
	// served to the browser could otherwise switch the protection off.
	settingChannelEnforce = "transport.channel_enforce"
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
// The keys it retires are the stored ones (changeRing says why). wasOn: the
// switch was already on before this.
func (k *keyring) enableChannelEnforce(d *DAL) (wasOn bool, err error) {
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
		prior, err := getSettingOn(tx, settingChannelEnforce)
		if err != nil {
			return err
		}
		wasOn = prior != nil && *prior == "true"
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
	k.mu.Lock()
	k.keys, k.activeID, k.shareOnly = next, id, retained
	k.mu.Unlock()
	return wasOn, nil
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
	// prepareCutOffNotice runs just before the cut, while the direct streams
	// still say who is on them, and answers what tells the assistant once the
	// cut is done (nil: nobody to tell).
	prepareCutOffNotice func() func()
	recheck             time.Duration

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
		e.cutDirectStreams(!on)
	}
	return next
}

// turnedOn is the API switch's half of enabled(): the ring is already swapped
// in memory. notice is false when enforce mode was already on.
func (e *channelEnforceState) turnedOn(notice bool) {
	e.set(true)
	e.cutDirectStreams(notice)
}

// Runs after set(true): an event stream that connects after this sees enforce
// on at its own check (HandleEventsApiEventsGet) and is refused there.
// Every turn-on writes a new signing key, and the API switch and a concurrent
// recheck can both see the same one: the cut and its notice happen once per
// key, or the assistant would be told twice.
func (e *channelEnforceState) cutDirectStreams(notice bool) {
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
	var tell func()
	if notice && e.prepareCutOffNotice != nil {
		tell = e.prepareCutOffNotice()
	}
	if e.kickDirect != nil {
		e.kickDirect()
	}
	e.cutMu.Unlock()
	if tell != nil {
		tell()
	}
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

func (s *apiServer) channelStatus() (channelStatusDTO, error) {
	out := channelStatusDTO{
		Enforce:         s.channelEnforceOn(),
		Keys:            []channelClientKeyDTO{},
		Machines:        []channelMachineStateDTO{},
		LegacyMemberIDs: []string{},
	}
	if s.channelID != nil {
		fp := channelKeyFingerprint(s.channelID.spki)
		out.ServerFingerprint = &fp
	}
	if err := s.dal.expirePendingBrowserKeys(channelJoinCutoff()); err != nil {
		return out, err
	}
	keys, err := s.dal.ListChannelClientKeys()
	if err != nil {
		return out, err
	}
	for _, k := range keys {
		dto := channelClientKeyDTO{
			KeyID: k.ID, Kind: k.Kind, Label: k.Label, Status: k.Status,
			Fingerprint: channelKeyFingerprint(k.PublicKey),
			CreatedTS:   k.CreatedTS, LastSeenTS: k.LastSeenTS,
		}
		if k.Status == channelKeyStatusPending {
			dto.ConfirmationCode = s.joinCodeFor(k.ID)
		}
		if k.MachineID != "" {
			mid := k.MachineID
			dto.MachineID = &mid
		}
		out.Keys = append(out.Keys, dto)
	}
	members, err := s.dal.ListMembers()
	if err != nil {
		return out, err
	}
	for _, m := range members {
		if m.RosterStatus != RosterStatusActive {
			continue
		}
		if m.Kind == machineKind {
			state, err := s.machineChannelState(m.ID)
			if err != nil {
				return out, err
			}
			out.Machines = append(out.Machines, channelMachineStateDTO{MachineID: m.ID, State: state})
			continue
		}
		if s.memberOnLegacyConnection(m.ID) {
			out.LegacyMemberIDs = append(out.LegacyMemberIDs, m.ID)
		}
	}
	return out, nil
}

func (s *apiServer) machineChannelState(machineID string) (string, error) {
	conflict, err := s.dal.GetChannelKeyConflict(machineID)
	if err != nil {
		return "", err
	}
	if conflict != nil {
		return "conflict", nil
	}
	live, err := s.dal.LiveMachineChannelKey(machineID)
	if err != nil {
		return "", err
	}
	if live != nil {
		return "joined", nil
	}
	return "not_joined", nil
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
	wasOn, err := s.keys.enableChannelEnforce(s.dal)
	if err != nil {
		internalError(w, err)
		return
	}
	if s.channelEnforce != nil {
		s.channelEnforce.turnedOn(!wasOn)
	}
	ttl := s.ownerTokenTTLValue()
	token, err := mintJWT(wireOwnerID, "owner", ttl, s.keys.signingSecret(), time.Now().Unix(), "")
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, channelEnforceResultDTO{Enforce: true, Token: token, ExpiresIn: ttl})
}

func (s *apiServer) HandleChannelKeyRemoveApiChannelKeysKeyIdRemovePost(w http.ResponseWriter, r *http.Request, keyId string) {
	found, err := s.dal.SetChannelClientKeyStatus(keyId, channelKeyStatusRevoked)
	if err != nil {
		internalError(w, err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "no channel client key "+keyId)
		return
	}
	s.HandleChannelStatusApiChannelStatusGet(w, r)
}

const channelEnforceHelp = `usage: ocserverd channel-enforce [on | off]
  (no argument)  show whether enforce mode is on
  on             accept only the encrypted channel: every credential issued before
                 now stops working and non-channel connections, including open
                 event streams, are refused (share links keep working); the
                 console can do this too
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
		if _, err := kr.enableChannelEnforce(d); err != nil {
			fmt.Fprintf(out, "[ocserverd] FATAL: turn enforce mode on: %v\n", err)
			return 1
		}
		fmt.Fprintln(out, "[ocserverd] channel-enforce: on — only the encrypted channel is accepted; every credential issued before now has stopped working (share links keep working)")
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
	return 0
}
