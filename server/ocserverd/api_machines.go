package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"shared"
	"sort"
	"strings"
	"time"

	"ocserverd/txguard"
)

const machineClaimTTLSecs int64 = 600

// One message for unknown, expired and used codes on purpose: telling them
// apart would be a guessing oracle.
const claimCodeDeniedMsg = "claim code is invalid, expired, or already used — " +
	"fetch a fresh boot command from the cockpit"

type machineClaimStore struct {
	mu    txguard.Mutex
	codes map[string]machineClaim
}

type machineClaim struct {
	machineID string
	expiresAt time.Time
}

func newMachineClaimStore() *machineClaimStore {
	return &machineClaimStore{codes: map[string]machineClaim{}}
}

func (st *machineClaimStore) mint(machineID string, now time.Time) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	code := base64.RawURLEncoding.EncodeToString(raw)
	st.mu.Lock()
	defer st.mu.Unlock()
	for k, v := range st.codes {
		if now.After(v.expiresAt) {
			delete(st.codes, k)
		}
	}
	st.codes[code] = machineClaim{
		machineID: machineID,
		expiresAt: now.Add(time.Duration(machineClaimTTLSecs) * time.Second),
	}
	return code, nil
}

// Constant-time scan on purpose: a map lookup on the attacker-supplied code
// would leak timing.
func (st *machineClaimStore) take(code string, now time.Time) (string, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for k, v := range st.codes {
		if subtle.ConstantTimeCompare([]byte(k), []byte(code)) == 1 {
			delete(st.codes, k)
			if now.After(v.expiresAt) {
				return "", false
			}
			return v.machineID, true
		}
	}
	return "", false
}

// The scheme comes from the Host (the T-78 rule, shared/base_scheme.go), NOT from
// r.TLS: TLS terminates at Cloudflare, so r.TLS is nil for 100% of production
// traffic. X-Forwarded-Proto is deliberately not used either (attacker-
// suppliable). The result is baked into the installed machine for good.
func requestBaseURL(r *http.Request) string {
	return baseURLForHost(r.Host)
}

func baseURLForHost(host string) string {
	return shared.SchemeForHost(host) + "://" + host
}

const bootCommandUnderEnforceMsg = "enforce mode is on: the old install command is no longer offered; " +
	"use POST /api/machines/install-command (the console's Install dialog does)"

func buildBootCommand(baseURL, code string) string {
	return "curl -fsSL '" + baseURL + "/install.sh?code=" + code + "' | bash"
}

const tmuxAutoInstall = `# Each installer reads </dev/null: under curl | bash stdin is the rest of this
# script, and an installer that reads it would swallow every line after it.
` + tmuxInstallSteps

// tmuxInstallSteps is also part of GET /install-machine.sh, which runs under sh.
const tmuxInstallSteps = `if ! command -v tmux >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "tmux not found — installing it with Homebrew..."
    brew install tmux </dev/null || true
  elif command -v apt-get >/dev/null 2>&1; then
    oc_sudo=sudo
    if [ "$(id -u)" = 0 ]; then
      oc_sudo=
    fi
    echo "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)..."
    $oc_sudo sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux' </dev/null >/dev/null || true
  fi
fi
`

type installTargetArgs struct{ env, flag string }

// installTarget names the station in an install script. The main station is named
// as well: a leftover OC_NAMESPACE in the user's shell would pick another one.
func installTarget(namespace string) installTargetArgs {
	if namespace == "" {
		return installTargetArgs{env: `OC_NAMESPACE="" `, flag: " --canonical"}
	}
	return installTargetArgs{env: `OC_NAMESPACE="` + namespace + `" `}
}

func buildInstallScript(baseURL, token, namespace string) string {
	station := installTarget(namespace)
	return `#!/usr/bin/env bash
# officraft — one-line remote warden installer (served by GET /install.sh).
# Usage: curl -fsSL '` + baseURL + `/install.sh?token=<jwt>' | bash
set -euo pipefail

# Precheck: only the KEY tools the install truly needs (not an exhaustive audit).
#   tmux — the warden spawns each member's session through it (installed just
#          below through Homebrew or apt-get when one is available).
#   curl — used just below to pull the ocwarden binary.
` + tmuxAutoInstall + `for tool in tmux curl; do
  if command -v "$tool" >/dev/null 2>&1; then
    continue
  fi
  echo "Error: $tool is required, please install it first" >&2
  echo "Fix: install it, then re-run this one-liner:" >&2
  echo "  macOS:  brew install $tool" >&2
  echo "  Linux:  sudo apt-get install -y $tool (or your distro's package manager)" >&2
  exit 1
done

# Pull the prebuilt ocwarden binary from the PUBLIC binary endpoint (no auth
# header needed — the boot token authorizes the install, not this fetch).
curl -fsSL "` + baseURL + `/api/warden/binary" -o ocwarden
chmod +x ocwarden

# Install the warden with the server-templated identity. --force makes a re-install
# ALWAYS OVERWRITE any prior warden on the box (後裝永遠覆蓋前裝).
` + station.env + `OC_BASE="` + baseURL + `" OC_TOKEN="` + token + `" ./ocwarden install --force` + station.flag + `
`
}

func buildInstallScriptWithCode(baseURL, code, namespace string) string {
	station := installTarget(namespace)
	return `#!/usr/bin/env bash
# officraft — one-line remote warden installer (served by GET /install.sh).
# Usage: curl -fsSL '` + baseURL + `/install.sh?code=<one-time code>' | bash
set -euo pipefail

# Precheck: only the KEY tools the install truly needs (not an exhaustive audit).
#   tmux — the warden spawns each member's session through it (installed just
#          below through Homebrew or apt-get when one is available).
#   curl — claims the machine token just below, then pulls the ocwarden binary.
#   sed  — extracts the token from the claim response JSON.
` + tmuxAutoInstall + `for tool in tmux curl sed; do
  if command -v "$tool" >/dev/null 2>&1; then
    continue
  fi
  echo "Error: $tool is required, please install it first" >&2
  echo "Fix: install it, then re-run this one-liner:" >&2
  echo "  macOS:  brew install $tool" >&2
  echo "  Linux:  sudo apt-get install -y $tool (or your distro's package manager)" >&2
  exit 1
done

# The binary endpoint names platforms the way Go does (GOOS/GOARCH).
case "$(uname -s)" in
  Darwin) OC_OS=darwin ;;
  Linux) OC_OS=linux ;;
  *) OC_OS="" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) OC_ARCH=amd64 ;;
  arm64 | aarch64) OC_ARCH=arm64 ;;
  *) OC_ARCH="" ;;
esac
if [ -z "$OC_OS" ] || [ -z "$OC_ARCH" ]; then
  echo "Error: OffiCraft does not run on this machine ($(uname -s) $(uname -m)). It runs on macOS and Linux, on x86_64 or arm64." >&2
  exit 1
fi
WARDEN_URL="` + baseURL + `/api/warden/binary?os=$OC_OS&arch=$OC_ARCH"

# Probe the warden binary availability BEFORE redeeming the one-time claim
# code — a server that cannot serve the binary must not burn the code.
PROBE_STATUS="$(curl -sI -o /dev/null -w '%{http_code}' "$WARDEN_URL" || true)"
if [ "$PROBE_STATUS" = 404 ]; then
  echo "Error: this server has no OffiCraft warden for $OC_OS/$OC_ARCH." >&2
  echo "The install code was NOT consumed." >&2
  exit 1
fi
if [ "$PROBE_STATUS" != 200 ]; then
  echo "Error: the server cannot serve the warden binary ($WARDEN_URL is unavailable)." >&2
  echo "Fix: redeploy the server with the prebuilt binaries (bin/ocwarden) or an embed-carrying build, then re-run this one-liner — the install code was NOT consumed." >&2
  exit 1
fi

# Exchange the ONE-TIME claim code for this machine's real exec-token FIRST —
# before any download — so an expired/used install link fails at the earliest
# possible point. The code is single-use: a replayed one-liner lands here.
if ! CLAIM_RESPONSE="$(curl -fsS -X POST "` + baseURL + `/api/machines/claim" \
  -H 'Content-Type: application/json' --data '{"code":"` + code + `"}')"; then
  echo "Error: this install link has expired or was already used." >&2
  echo "Fix: go back to the 'Install machine' window and press the refresh icon (↻, 'Regenerate command') next to the command; if you do not see that icon, close the window and open it again (Monitor › Machines, 'Install' in this machine's menu) to get a new command, then run it." >&2
  echo "修正：回到「安裝機器」視窗按指令旁的重新產生圖示（↻）；如果沒有看到這個圖示，關掉視窗後到「監控 › 機器資訊」的機器選單按「安裝」重新開啟，取得新指令後再執行。" >&2
  exit 1
fi
# The token is a base64url JWT — no quote/backslash can appear inside it.
OC_TOKEN="$(printf '%s' "$CLAIM_RESPONSE" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
if [ -z "$OC_TOKEN" ]; then
  echo "Error: this install link has expired or was already used." >&2
  echo "Fix: go back to the 'Install machine' window and press the refresh icon (↻, 'Regenerate command') next to the command; if you do not see that icon, close the window and open it again (Monitor › Machines, 'Install' in this machine's menu) to get a new command, then run it." >&2
  echo "修正：回到「安裝機器」視窗按指令旁的重新產生圖示（↻）；如果沒有看到這個圖示，關掉視窗後到「監控 › 機器資訊」的機器選單按「安裝」重新開啟，取得新指令後再執行。" >&2
  exit 1
fi

# Pull the prebuilt ocwarden binary from the PUBLIC binary endpoint (no auth
# header needed — the claimed token authorizes the install, not this fetch).
curl -fsSL "$WARDEN_URL" -o ocwarden
chmod +x ocwarden

# Install the warden with the server-templated identity. --force makes a re-install
# ALWAYS OVERWRITE any prior warden on the box (後裝永遠覆蓋前裝).
` + station.env + `OC_BASE="` + baseURL + `" OC_TOKEN="$OC_TOKEN" ./ocwarden install --force` + station.flag + `
`
}

const (
	binStatusCurrent = "current"
	binStatusStale   = "stale"
)

// A comparison verdict only — no per-machine version numbers (owner-approved).
func (s *apiServer) machineBinStatus(machineID string) *string {
	if s.telemetry == nil {
		return nil
	}
	entry := s.telemetry.Get(machineID)
	if entry == nil {
		return nil
	}
	reported, _ := entry["binaries"].(map[string]any)
	if len(reported) == 0 {
		return nil
	}
	platform, reportedPlatform := entry["platform"].(string)
	if !reportedPlatform {
		platform = serverBinPlatform.wire()
	}
	embedded := s.binHashes[platform]
	if len(embedded) == 0 {
		return nil
	}
	matched := 0
	for name, want := range embedded {
		got, isStr := reported[name].(string)
		if !isStr || got == "" {
			continue
		}
		if got != want {
			verdict := binStatusStale
			return &verdict
		}
		matched++
	}
	if matched == len(embedded) {
		verdict := binStatusCurrent
		return &verdict
	}
	return nil
}

// Mirrors the producer's consts in cli/ocwarden/cutover.go — a separate Go
// module with no import between them.
const (
	wardenShapeAnchor  = "anchor"
	wardenShapeLegacy  = "legacy"
	wardenShapeUnknown = "unknown"
)

// "unknown" is a verdict the warden REPORTED; an absent field means a warden
// build that predates the anchor cutover. Never convert one into the other.
func ValidWardenShape(shape string) bool {
	return shape == wardenShapeAnchor || shape == wardenShapeLegacy ||
		shape == wardenShapeUnknown
}

func (s *apiServer) machineWardenShape(machineID string) *string {
	if s.telemetry == nil {
		return nil
	}
	entry := s.telemetry.Get(machineID)
	if entry == nil {
		return nil
	}
	shape, isStr := entry["warden_shape"].(string)
	if !isStr || shape == "" {
		return nil
	}
	return &shape
}

// Mirrors the producer's consts in cli/ocwarden/cutovereffect.go (same
// cross-module arrangement as the shape vocabulary above).
const (
	cutoverEffectEffective    = "effective"
	cutoverEffectNotEffective = "not_effective"
	cutoverEffectUnproven     = "unproven"
)

// "unproven" is a reported verdict of its own, and absent (nil) is yet another
// state; never collapse any of them into another — a two-valued light once
// showed a machine whose cutover had NOT taken effect green for three hours.
func ValidCutoverEffect(effect string) bool {
	return effect == cutoverEffectEffective || effect == cutoverEffectNotEffective ||
		effect == cutoverEffectUnproven
}

func (s *apiServer) machineCutoverEffect(machineID string) *string {
	if s.telemetry == nil {
		return nil
	}
	entry := s.telemetry.Get(machineID)
	if entry == nil {
		return nil
	}
	effect, isStr := entry["cutover_effect"].(string)
	if !isStr || effect == "" {
		return nil
	}
	return &effect
}

const (
	claudeCredSourceFile     = "file"
	claudeCredSourceKeychain = "keychain"
	claudeCredSourceBoth     = "both"
	claudeCredSourceNone     = "none"
)

func (s *apiServer) machineClaudeInfo(machineID string) (version, credSource *string, subReadable *bool) {
	if s.telemetry == nil {
		return nil, nil, nil
	}
	entry := s.telemetry.Get(machineID)
	if entry == nil {
		return nil, nil, nil
	}
	probe, _ := entry["claude"].(map[string]any)
	if len(probe) == 0 {
		return nil, nil, nil
	}
	if v, isStr := probe["version"].(string); isStr && v != "" {
		version = &v
	}
	credFile, hasFile := probe["cred_file"].(bool)
	keychain, hasKeychain := probe["keychain"].(bool)
	switch {
	case hasFile && hasKeychain:
		verdict := claudeCredSourceNone
		switch {
		case credFile && keychain:
			verdict = claudeCredSourceBoth
		case credFile:
			verdict = claudeCredSourceFile
		case keychain:
			verdict = claudeCredSourceKeychain
		}
		credSource = &verdict
	case hasFile && credFile:
		verdict := claudeCredSourceFile
		credSource = &verdict
	case hasKeychain && keychain:
		verdict := claudeCredSourceKeychain
		credSource = &verdict
	}
	if b, isBool := probe["sub_readable"].(bool); isBool {
		subReadable = &b
	}
	return version, credSource, subReadable
}

func (s *apiServer) machineRuntimeCapabilities(machineID string) map[string]RuntimeCapabilityDTO {
	out := map[string]RuntimeCapabilityDTO{}
	entry := s.telemetry.Get(machineID)
	if entry == nil {
		return out
	}
	raw, _ := entry["runtimes"].(map[string]any)
	for name, value := range raw {
		if !ValidRuntime(name) {
			continue
		}
		obj, ok := value.(map[string]any)
		if !ok {
			continue
		}
		capability := RuntimeCapabilityDTO{}
		if v, ok := obj["installed"].(bool); ok {
			capability.Installed = &v
		}
		if v, ok := obj["logged_in"].(bool); ok {
			capability.LoggedIn = &v
		}
		if v, ok := obj["version"].(string); ok {
			capability.Version = &v
		}
		if v, ok := obj["below_notify_minimum"].(bool); ok && name == RuntimeClaude {
			capability.BelowNotifyMinimum = &v
		}
		out[name] = capability
	}
	return out
}

// runtimePlacementRefusal answers why machineID cannot boot runtime, as the
// "<detail>" of a machine_unavailable reason; "" means it can.
func (s *apiServer) runtimePlacementRefusal(machineID, runtime string) string {
	normalized := NormalizeRuntime(runtime)
	notProvided := "does not provide the '" + normalized + "' runtime"
	capabilities := s.machineRuntimeCapabilities(machineID)
	// Pre-capability wardens are Claude wardens by construction; Codex never gets
	// this inference and stays fail-closed until probed.
	if len(capabilities) == 0 {
		if normalized == RuntimeClaude {
			return ""
		}
		return notProvided
	}
	capability, ok := capabilities[normalized]
	if !ok {
		return notProvided
	}
	// Claude's installed flag stays ungated: a warden that cannot find claude
	// refuses the spawn itself and says why.
	if normalized != RuntimeClaude && (capability.Installed == nil || !*capability.Installed) {
		return notProvided
	}
	// A reported logged-out runtime does not refuse here — an owner ruling, do not
	// add it back: the machine checks again when the start arrives and refuses it
	// there, so a login since the last report is never turned away.
	return ""
}

// runtimeReportedLoggedOut is the reading behind the logged-out warning mark.
func (s *apiServer) runtimeReportedLoggedOut(machineID, runtime string, now float64) bool {
	capability, ok := s.machineRuntimeCapabilities(machineID)[runtime]
	if !ok || capability.LoggedIn == nil || *capability.LoggedIn {
		return false
	}
	// Telemetry is never cleared on disconnect: a stale logged-out reading is
	// unknown, and unknown never counts as logged out.
	return !*runtimeCapabilitiesStale(s.telemetry.Get(machineID), true, now)
}

// An older warden hands a family word to Codex verbatim and the member never
// comes online.
func (s *apiServer) machineResolvesCodexModel(machineID, runtime, model string) bool {
	if NormalizeRuntime(runtime) != RuntimeCodex || !isCodexModelFamily(model) {
		return true
	}
	runtimes, _ := s.telemetry.Get(machineID)["runtimes"].(map[string]any)
	codex, _ := runtimes[RuntimeCodex].(map[string]any)
	resolves, _ := codex["model_families"].(bool)
	return resolves
}

// frontend/src/lib/lastOpReason.ts parses this sentence to reword it; change
// both together or the owner sees the English line.
func codexFamilyUnresolvedDetail(model string) string {
	return "runs a warden too old to resolve the Codex model family '" + model +
		"' — upgrade that machine's warden, or set a full model id"
}

// Both nil together for a machine never verified: collapsing that into `false`
// would lump it with a machine genuinely still on an old key, and the owner must
// act oppositely on the two.
func (s *apiServer) machineTokenKey(m Member) (*string, *bool) {
	if m.TokenKeyID == "" {
		return nil, nil
	}
	id := m.TokenKeyID
	current := s.keys != nil && s.keys.activeKeyID() == id
	return &id, &current
}

func (s *apiServer) HandleListMachinesApiMachinesGet(w http.ResponseWriter, r *http.Request) {
	members, err := s.dal.ListMembers()
	if err != nil {
		internalError(w, err)
		return
	}
	machineNames, err := s.dal.MachineDisplayNames()
	if err != nil {
		internalError(w, err)
		return
	}
	rows := []machineDTO{}
	for _, m := range members {
		if m.Kind != machineKind || m.RosterStatus != RosterStatusActive {
			continue
		}
		display := machineNames[m.ID]
		if display == "" {
			display = m.Name
		}
		claudeVersion, claudeCredSource, claudeSubReadable := s.machineClaudeInfo(m.ID)
		tokenKeyID, tokenKeyCurrent := s.machineTokenKey(m)
		rows = append(rows, machineDTO{
			MachineID:           m.ID,
			DisplayName:         display,
			Online:              s.hub.IsOnline(m.ID),
			IsSelf:              m.ID == ServerSelfHost,
			BinStatus:           s.machineBinStatus(m.ID),
			ClaudeVersion:       claudeVersion,
			ClaudeCredSource:    claudeCredSource,
			ClaudeSubReadable:   claudeSubReadable,
			RuntimeCapabilities: s.machineRuntimeCapabilities(m.ID),
			WardenShape:         s.machineWardenShape(m.ID),
			CutoverEffect:       s.machineCutoverEffect(m.ID),
			TokenKeyID:          tokenKeyID,
			TokenKeyCurrent:     tokenKeyCurrent,
		})
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].IsSelf && !rows[j].IsSelf })
	writeJSON(w, http.StatusOK, rows)
}

func (s *apiServer) HandleOnboardMachineApiMachinesPost(w http.ResponseWriter, r *http.Request) {
	var body MachineOnboardDTO
	if !decodeJSONBodyRequired(w, r, &body, "display_name") {
		return
	}
	displayName := trimString(body.DisplayName)
	if displayName == "" {
		writeError(w, http.StatusUnprocessableEntity, "display_name is required")
		return
	}
	if nameHasLineBreak(displayName) {
		writeError(w, http.StatusUnprocessableEntity, nameLineBreakMsg)
		return
	}
	// ttl_days remains accepted for wire compatibility; the lifetime does not
	// come from it.
	member := Member{
		ID:   "m-" + newHexID(12),
		Name: displayName,
		Kind: machineKind,
		// A warden carries NO self-binding: routing resolves it by its own id, which
		// IS the machine id.
		DesiredMachineID: "",
		DesiredState:     DesiredStateOffline,
		Effort:           "medium",
		RosterStatus:     RosterStatusActive,
	}
	if err := s.dal.inTx(func(tx *writeTx) error {
		if err := createMemberRowOn(tx, member); err != nil {
			return err
		}
		return putMachineAliasOn(tx, MachineAlias{
			MachineID:   member.ID,
			DisplayName: displayName,
		})
	}); err != nil {
		internalError(w, err)
		return
	}
	s.publishMemberPatch(member, requestTrigger(r))
	token, err := s.mintWardenToken(member)
	if err != nil {
		internalError(w, err)
		return
	}
	code, err := s.machineClaims.mint(member.ID, time.Now())
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, machineOnboardResultDTO{
		MemberID:  member.ID,
		MachineID: member.ID,
		Token:     token,

		ExpiresIn:      int64(s.wardenCredLifetimeValue()),
		BootCommand:    buildBootCommand(requestBaseURL(r), code),
		ClaimCode:      code,
		ClaimExpiresIn: machineClaimTTLSecs,
	})
}

// Every re-install entry point must call this BEFORE installing, or the fresh
// warden reconnects straight into a standing uninstall order (a real
// uninstall→re-install loop).
//
// The fold lands on the row as it is inside its transaction, and *m becomes that row.
func (s *apiServer) clearResidualUninstall(m *Member, trigger string) error {
	if m.DesiredState != DesiredStateUninstall {
		return nil
	}
	folded, fresh, err := s.foldUninstallIntentOnRow(m.ID)
	if err != nil {
		return err
	}
	if fresh != nil {
		*m = *fresh
	}
	if folded != nil {
		s.publishMemberPatch(*folded, trigger)
	}
	return nil
}

func (s *apiServer) HandleMachineBootCommandApiMachinesMachineIdBootCommandGet(w http.ResponseWriter, r *http.Request, machineId string) {
	// Its install.sh runs unverified downloads and is refused under enforce
	// anyway; the channel install command replaces it.
	if s.channelEnforceOn() {
		writeError(w, http.StatusConflict, bootCommandUnderEnforceMsg)
		return
	}
	machine, err := s.resolveMachine(machineId)
	if err != nil {
		writeResolveError(w, err, "machine", machineId)
		return
	}
	if err := s.clearResidualUninstall(machine, requestTrigger(r)); err != nil {
		internalError(w, err)
		return
	}
	token, err := s.mintWardenToken(*machine)
	if err != nil {
		internalError(w, err)
		return
	}
	code, err := s.machineClaims.mint(machine.ID, time.Now())
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, bootCommandResultDTO{
		MachineID:      machine.ID,
		BootCommand:    buildBootCommand(requestBaseURL(r), code),
		Token:          token,
		ExpiresIn:      int64(s.wardenCredLifetimeValue()),
		ClaimCode:      code,
		ClaimExpiresIn: machineClaimTTLSecs,
	})
}

func (s *apiServer) HandleClaimMachineTokenApiMachinesClaimPost(w http.ResponseWriter, r *http.Request) {
	var body MachineClaimDTO
	if !decodeJSONBodyRequired(w, r, &body, "code") {
		return
	}
	machineID, ok := s.machineClaims.take(body.Code, time.Now())
	if !ok {
		writeError(w, http.StatusUnauthorized, claimCodeDeniedMsg)
		return
	}
	machine, err := s.resolveMachine(machineID)
	if err != nil {
		writeError(w, http.StatusUnauthorized, claimCodeDeniedMsg)
		return
	}
	token, err := s.mintWardenToken(*machine)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, machineClaimResultDTO{
		Token:     token,
		ExpiresIn: int64(s.wardenCredLifetimeValue()),
		MachineID: machine.ID,
	})
}

const renewNotAWardenMsg = "only a machine credential can be renewed here; " +
	"this endpoint acts on the caller and takes no target"

// Takes no body on purpose: the machine acted on is the caller's own verified
// `sub`, so renewing someone else's credential is impossible by construction.
// Do not add a target parameter — target + check is strictly weaker.
// The route floor (principalMachine) admits ordinary agents too; resolveMachine
// is what keeps this warden-only.
func (s *apiServer) HandleRenewMachineCredentialApiMachinesRenewCredentialPost(w http.ResponseWriter, r *http.Request) {
	machine, err := s.resolveMachine(currentActor(r))
	if err != nil {
		writeError(w, http.StatusForbidden, renewNotAWardenMsg)
		return
	}
	token, err := s.mintWardenToken(*machine)
	if err != nil {
		writeError(w, http.StatusForbidden, renewNotAWardenMsg)
		return
	}
	writeJSON(w, http.StatusOK, machineClaimResultDTO{
		Token:     token,
		ExpiresIn: int64(s.wardenCredLifetimeValue()),
		MachineID: machine.ID,
	})
}

// Why this endpoint stays although the credential has an exp again: wardens
// installed while credentials were permanent hold ones with no exp, and an exp is
// fixed at mint time — the token records what the lifetime WAS, this says what
// it IS.
// Why the renew decision stays on the warden rather than being pushed down the
// `renew` verb: that would make every renewal depend on the SSE downlink, which
// is fail-closed on reachability, so a broken stream would silently never renew.
func (s *apiServer) HandleMachineCredentialPolicyApiMachinesCredentialPolicyGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, machineCredentialPolicyDTO{
		LifetimeSecs: s.wardenCredLifetimeValue(),
	})
}

// bootstrap-here / teardown-here run ocwarden as a CHILD of this server, and the
// child's env decides WHICH instance gets installed or booted out (an inherited
// OC_NAMESPACE, WARDEN_INSTALL_DRYRUN or OC_AGENT_BIN used to steer it). An
// allowlist, not a denylist: cli/ocwarden is a separate module, so a denylist
// silently rots as keys are added, while a missing allowlisted key fails loudly.
// OC_ID is deliberately absent — identity rides solely in the token's sub.
//   - HOME: the child derives root/tokfile/plist from it.
//   - PATH: the child execs `launchctl` and resolves the claude/codex shim by it.
//   - OC_CLAUDE_BIN / OC_CODEX_BIN: stamped into the serve plist for this relay
//     by bin/install.sh and bin/ocserver install (guard:
//     bin/tests/install-claude-stamp.sh); without them the warden refuses spawns.
//   - OC_CLAUDE_CRED_CHECK: an operator's shell export reaches a launchd warden
//     only through this relay.
//
// OC_BASE / OC_TOKEN / OC_NAMESPACE are appended by the callers afterwards, so
// an inherited value can never shadow them.
var ocwardenChildEnvAllowlist = []string{
	"HOME",
	"PATH",
	"OC_CLAUDE_BIN",
	"OC_CODEX_BIN",
	"OC_CLAUDE_CRED_CHECK",
}

// Absent keys stay absent: "unset" and "set to empty" differ to the child.
func ocwardenChildEnv(environ []string) []string {
	allowed := make(map[string]bool, len(ocwardenChildEnvAllowlist))
	for _, k := range ocwardenChildEnvAllowlist {
		allowed[k] = true
	}
	out := make([]string, 0, len(ocwardenChildEnvAllowlist))
	for _, kv := range environ {
		eq := strings.IndexByte(kv, '=')
		if eq <= 0 {
			continue
		}
		if allowed[kv[:eq]] {
			out = append(out, kv)
		}
	}
	return out
}

// A var so tests can rebind it and assert the exact child env — the only thing
// proving both call sites use ocwardenChildEnv (reverting them to os.Environ()
// once left the whole suite green).
var runOcwarden = execOcwarden

func execOcwarden(binPath string, args []string, env []string) (int, string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, args...)
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return -1, string(out), true
	}
	exitCode := 0
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			return -1, string(out) + err.Error(), false
		}
	}
	return exitCode, string(out), false
}

// Embed-only on purpose: a stale bin/ocwarden under the CWD must never be run
// (bootstrap-here once installed a frozen checkout's stale warden that way).
func (s *apiServer) resolveOcwardenBinary(w http.ResponseWriter) (string, bool) {
	embedded := s.ocwardenFS
	if embedded == nil {
		embedded = bindistPlatformFS(bindistFS(), serverBinPlatform)
	}
	path, err := s.resolveOcwardenBinaryFrom(embedded)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable,
			"ocwarden binary is not available (no embedded copy in this server build): "+err.Error())
		return "", false
	}
	return path, true
}

func (s *apiServer) resolveOcwardenBinaryFrom(embedded fs.FS) (string, error) {
	data, err := fs.ReadFile(embedded, "ocwarden")
	if err != nil {
		return "", err
	}
	anchor, err := fs.ReadFile(embedded, "officraft")
	if err != nil {
		return "", err
	}
	if s.binCacheDir == "" {
		return "", errors.New("no binary cache directory configured")
	}
	if _, err := materializeBinary(s.binCacheDir, "officraft", anchor); err != nil {
		return "", err
	}
	return materializeBinary(s.binCacheDir, "ocwarden", data)
}

// {machine_id} is not a target selector: ocwarden installs under THIS host's
// HOME / uid / namespace, so naming machine B would overwrite this host's warden
// with B's credentials and roster row.
func bootstrapHereForeignTargetMsg(machineID string) string {
	return "bootstrap-here only ever installs the warden running on THIS server " +
		"host — it carries no machine selector, so it cannot reach " + machineID +
		"; refusing rather than overwriting this host's warden with another " +
		"machine's identity. To install a different machine, fetch its own " +
		"one-liner with GET /api/machines/{member_id}/boot-command and run it " +
		"on that host."
}

func bootstrapHereRefusal(machineID string) string {
	if machineID == ServerSelfHost {
		return ""
	}
	return bootstrapHereForeignTargetMsg(machineID)
}

func (s *apiServer) HandleBootstrapHereApiMachinesMachineIdBootstrapHerePost(w http.ResponseWriter, r *http.Request, machineId string) {
	machine, err := s.resolveMachine(machineId)
	if err != nil {
		writeResolveError(w, err, "machine", machineId)
		return
	}
	// Refuse before touching ANY state, or a foreign call still zeroes the target's
	// uninstall intent.
	if refusal := bootstrapHereRefusal(machine.ID); refusal != "" {
		writeError(w, http.StatusConflict, refusal)
		return
	}
	if err := s.clearResidualUninstall(machine, requestTrigger(r)); err != nil {
		internalError(w, err)
		return
	}
	binPath, ok := s.resolveOcwardenBinary(w)
	if !ok {
		return
	}
	// The base comes from the server, not the caller's Host: over MCP loopbackCall
	// synthesises `Host: "loopback"`, which handed the installer OC_BASE=http://loopback.
	res, err := s.runWardenInstallHere(*machine, binPath, s.selfBase)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *apiServer) runWardenInstallHere(machine Member, binPath, baseURL string) (bootstrapResultDTO, error) {
	env := ocwardenChildEnv(os.Environ())
	args := []string{"install", "--force"}
	if s.channelID != nil && s.channelJoinCodes != nil {
		// The warden joins the encrypted channel before it installs and takes its
		// credential from the join: that works with enforce mode on, and when its
		// old key was revoked and its old credential may no longer register one.
		// The code rides in the environment like OC_TOKEN: another account on
		// this host can read a process's arguments, not its environment.
		code, err := s.channelJoinCodes.mint(machine.ID, time.Now())
		if err != nil {
			return bootstrapResultDTO{}, err
		}
		args = append(args, "--base", baseURL, "--server-key", channelKeyFingerprint(s.channelID.spki))
		env = append(env, "OC_JOIN_CODE="+code)
	} else {
		token, err := s.mintWardenToken(machine)
		if err != nil {
			return bootstrapResultDTO{}, err
		}
		env = append(env, "OC_BASE="+baseURL, "OC_TOKEN="+token)
	}
	if s.namespace != "" {
		env = append(env, "OC_NAMESPACE="+s.namespace)
	} else {
		args = append(args, "--canonical")
	}
	exitCode, log, timedOut := runOcwarden(binPath, args, env)
	if timedOut {
		return bootstrapResultDTO{
			MachineID: machine.ID,
			OK:        false,
			ExitCode:  -1,
			Log:       "ocwarden install timed out (exceeded 60s) — no changes confirmed",
		}, nil
	}
	return bootstrapResultDTO{
		MachineID: machine.ID,
		OK:        exitCode == 0,
		ExitCode:  exitCode,
		Log:       log,
	}, nil
}

func (s *apiServer) runWardenTeardownHere(binPath string) (int, string, bool) {
	env := ocwardenChildEnv(os.Environ())
	args := []string{"teardown"}
	if s.namespace != "" {
		env = append(env, "OC_NAMESPACE="+s.namespace)
	} else {
		// The CLI refuses an implicit canonical target; a bare `teardown`
		// would exit 1 forever and, since removal keys off exit 0, strand the machine
		// in the roster.
		args = append(args, "--canonical")
	}
	return runOcwarden(binPath, args, env)
}

const serverSelfUndeletableMsg = "the server-local machine cannot be deleted"

// teardown-here never consumed {machine_id}: pointed at machine B it
// tore down THIS host's warden and removed B from the roster. The refusal
// deliberately offers no bypass.
func teardownHereForeignTargetMsg(machineID string) string {
	return "teardown-here only ever tears down the warden running on THIS server " +
		"host — it carries no machine selector, so it cannot reach " + machineID +
		"; refusing rather than destroying this host's daemon under another " +
		"machine's name. To retire a different machine, use POST " +
		"/api/machines/{member_id}/uninstall (the remote uninstall the target's " +
		"own warden executes) and then DELETE /api/machines/{member_id}. To " +
		"repair this host's own warden, use install_warden_on_server_host — it " +
		"runs `ocwarden install --force`, which overwrites an existing install, " +
		"so nothing has to be torn down first."
}

// One either/or, not two consecutive guards: as two guards the second condition
// was provably always true (replacing it with `if true` left the suite green).
// It never returns "" today: server-self is unretirable (soft-deleting it
// revokes the token of every member placed on it) and every other machine is
// unreachable, so the subprocess path is dead through HTTP. It is kept
// because retiring a frozen-wire route is an owner decision; this function is
// the one place that changes then. The two messages must not merge: they send
// the caller to different fixes (repair vs retire).
func teardownHereRefusal(machineID string) string {
	if machineID == ServerSelfHost {
		return serverSelfUndeletableMsg
	}
	return teardownHereForeignTargetMsg(machineID)
}

func (s *apiServer) HandleTeardownHereApiMachinesMachineIdTeardownHerePost(w http.ResponseWriter, r *http.Request, machineId string) {
	machine, err := s.resolveMachine(machineId)
	if err != nil {
		writeResolveError(w, err, "machine", machineId)
		return
	}
	if refusal := teardownHereRefusal(machine.ID); refusal != "" {
		writeError(w, http.StatusConflict, refusal)
		return
	}
	binPath, ok := s.resolveOcwardenBinary(w)
	if !ok {
		return
	}
	exitCode, log, timedOut := s.runWardenTeardownHere(binPath)
	if timedOut {
		writeJSON(w, http.StatusOK, machineTeardownHereResultDTO{
			MachineID: machine.ID,
			OK:        false,
			ExitCode:  -1,
			Log: "ocwarden teardown timed out (exceeded 60s) — daemon not " +
				"confirmed torn down, member kept",
			Removed: false,
		})
		return
	}
	removed := exitCode == 0
	if removed {
		before := *machine
		machine.RosterStatus = RosterStatusRemoved
		machine.DesiredState = DesiredStateOffline
		if err := s.writeMemberChanges(before, *machine, requestTrigger(r)); err != nil {
			internalError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, machineTeardownHereResultDTO{
		MachineID: machine.ID,
		OK:        removed,
		ExitCode:  exitCode,
		Log:       log,
		Removed:   removed,
	})
}

// The 409 gate counts ONLY agents actually online on this machine right now
// (hub.AgentsOnMachine); offline agents merely bound here never block.
func (s *apiServer) HandleUninstallMachineApiMachinesMemberIdUninstallPost(w http.ResponseWriter, r *http.Request, memberId string) {
	if _, err := s.resolveMachine(memberId); err != nil {
		writeResolveError(w, err, "machine", memberId)
		return
	}
	if agents := s.hub.AgentsOnMachine(memberId); len(agents) > 0 {
		writeError(w, http.StatusConflict,
			"machine still has agent(s) running; move or stop them first")
		return
	}
	online := s.hub.IsOnline(memberId)
	var m Member
	err := s.dal.inTx(func(tx *writeTx) error {
		cur, err := resolveMachineOn(tx, memberId)
		if err != nil {
			return err
		}
		before := *cur
		if online {
			cur.DesiredState = DesiredStateUninstall
		} else {
			cur.DesiredState = DesiredStateOffline
		}
		m = *cur
		return writeMemberOn(tx, before, m)
	})
	if err != nil {
		writeResolveTxError(w, err, "machine", memberId)
		return
	}
	s.publishMemberPatch(m, requestTrigger(r))
	s.reconcileMemberNow(m.ID)
	writeJSON(w, http.StatusOK, machineUninstallResultDTO{
		MemberID:   m.ID,
		MachineID:  m.ID,
		Dispatched: online,
	})
}

// Fire-and-forget by design: the warden's self-update is idempotent
// (content-hash swap), so there is no durable intent; an offline warden
// self-updates on reconnect, and an older warden skips the unknown verb safely.
func (s *apiServer) HandleUpgradeMachineApiMachinesMemberIdUpgradePost(w http.ResponseWriter, r *http.Request, memberId string) {
	m, err := s.resolveMachine(memberId)
	if err != nil {
		writeResolveError(w, err, "machine", memberId)
		return
	}
	dispatched := false
	// --no-reconcile gates this one dispatch; it is NOT a server-wide gate over
	// warden commands (spec/lifecycle.md §4.1).
	if !s.noReconcile {
		if frame, ok := buildTargetFrame(reconcileCmdUpdate, m.ID); ok {
			dispatched = s.enqueueWardenFrame(m.ID, frame)
		}
	}
	writeJSON(w, http.StatusOK, machineUpgradeResultDTO{
		MemberID:   m.ID,
		MachineID:  m.ID,
		Dispatched: dispatched,
	})
}

func (s *apiServer) HandleDeleteMachineApiMachinesMemberIdDelete(w http.ResponseWriter, r *http.Request, memberId string) {
	// The open resolver on purpose: the kind check below is the real guard, and it
	// answers the honest 409 "not a warden" rather than a 404.
	m, err := s.resolveMember(memberId, anyMember)
	if err != nil {
		writeResolveError(w, err, "member", memberId)
		return
	}
	if m.Kind != machineKind {
		writeError(w, http.StatusConflict,
			"member '"+memberId+"' is not a warden machine (kind='"+m.Kind+"')")
		return
	}
	if m.ID == ServerSelfHost {
		writeError(w, http.StatusConflict, serverSelfUndeletableMsg)
		return
	}
	if s.hub != nil && len(s.hub.AgentsOnMachine(m.ID)) > 0 {
		writeError(w, http.StatusConflict,
			"machine still has agent(s) running; move or stop them first")
		return
	}
	// Removed on the row as it is inside the transaction: a column another writer
	// landed since the read above (a connect edge's session anchor) stands.
	var removed Member
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := getMemberOn(tx, m.ID)
		if err != nil {
			return err
		}
		if cur == nil {
			return errNotFound
		}
		before := *cur
		cur.RosterStatus = RosterStatusRemoved
		cur.DesiredState = DesiredStateOffline
		removed = *cur
		if err := writeMemberOn(tx, before, *cur); err != nil {
			return err
		}
		// The channel handshake judges the key alone, not the roster: a key left
		// active would still count as a joined device under enforce mode.
		return revokeMachineChannelKeysOn(tx, cur.ID)
	})
	if err != nil {
		writeResolveTxError(w, err, "member", memberId)
		return
	}
	if s.hub != nil {
		s.hub.CutMachine(removed.ID)
	}
	if s.channel != nil {
		s.channel.closeMachineConns(removed.ID)
	}
	s.publishMemberPatch(removed, requestTrigger(r))
	writeJSON(w, http.StatusOK, machineDeleteResultDTO{
		MemberID:  m.ID,
		MachineID: m.ID,
		Removed:   true,
	})
}

func (s *apiServer) HandleUpdateAccountApiAccountsAccountIdPatch(w http.ResponseWriter, r *http.Request, accountId string) {
	var body AliasUpdateDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.DisplayName == nil {
		writeError(w, http.StatusUnprocessableEntity, "display_name is required")
		return
	}
	name := trimString(*body.DisplayName)
	if name == "" {
		writeError(w, http.StatusUnprocessableEntity, "display_name cannot be blank")
		return
	}
	alias := AccountAlias{Account: accountId, DisplayName: name}
	if err := ValidateAccountAlias(alias); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err := s.dal.inTx(func(*writeTx) error { return s.dal.PutAccountAlias(alias) }); err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, aliasDTO{
		ID:            accountId,
		DisplayName:   name,
		OwnerID:       wireOwnerID,
		SchemaVersion: wireSchemaVersion,
	})
}

func (s *apiServer) HandleUpdateMachineApiMachinesMachineIdPatch(w http.ResponseWriter, r *http.Request, machineId string) {
	var body AliasUpdateDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.DisplayName == nil {
		writeError(w, http.StatusUnprocessableEntity, "display_name is required")
		return
	}
	name := trimString(*body.DisplayName)
	if name == "" {
		writeError(w, http.StatusUnprocessableEntity, "display_name cannot be blank")
		return
	}
	if nameHasLineBreak(name) {
		writeError(w, http.StatusUnprocessableEntity, nameLineBreakMsg)
		return
	}
	alias := MachineAlias{MachineID: machineId, DisplayName: name}
	if err := ValidateMachineAlias(alias); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err := s.dal.inTx(func(*writeTx) error { return s.dal.PutMachineAlias(alias) }); err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, aliasDTO{
		ID:            machineId,
		DisplayName:   name,
		OwnerID:       wireOwnerID,
		SchemaVersion: wireSchemaVersion,
	})
}

// ?token= is the legacy form; its script is kept byte-identical indefinitely.
func (s *apiServer) HandleInstallScriptInstallShGet(w http.ResponseWriter, r *http.Request, params HandleInstallScriptInstallShGetParams) {
	if (params.Token == nil) == (params.Code == nil) {
		writeError(w, http.StatusUnprocessableEntity,
			"exactly one of ?code= or ?token= is required")
		return
	}
	var script string
	if params.Code != nil {
		script = buildInstallScriptWithCode(requestBaseURL(r), *params.Code, s.namespace)
	} else {
		script = buildInstallScript(requestBaseURL(r), *params.Token, s.namespace)
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(script))
}

func serveBinary(w http.ResponseWriter, r *http.Request, filename string, embedded fs.FS) {
	// An old program kept on the way does not match the station's signed list, so
	// the machine would refuse it and tell the Owner it may have been replaced.
	w.Header().Set("Cache-Control", "no-store")
	data, err := fs.ReadFile(embedded, filename)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable,
			filename+" binary is not available (no embedded copy in this server build)")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	http.ServeContent(w, r, filename, time.Time{}, bytes.NewReader(data))
}

// Each omitted parameter falls back to the server's own value: a warden that
// predates the parameters was downloaded as the server's own platform.
func requestedBinPlatform(goos, goarch *string) binPlatform {
	platform := serverBinPlatform
	if goos != nil {
		platform.os = *goos
	}
	if goarch != nil {
		platform.arch = *goarch
	}
	return platform
}

func (s *apiServer) bindistRoot() fs.FS {
	if s.bindist != nil {
		return s.bindist
	}
	return bindistFS()
}

func (s *apiServer) serveBinaryFor(w http.ResponseWriter, r *http.Request, filename string, platform binPlatform) {
	if platform == serverBinPlatform {
		serveBinary(w, r, filename, bindistPlatformFS(s.bindistRoot(), platform))
		return
	}
	if !platform.valid() {
		writeError(w, http.StatusNotFound, "this server carries no "+filename+" binary for that platform")
		return
	}
	embedded := bindistPlatformFS(s.bindistRoot(), platform)
	if _, err := fs.Stat(embedded, filename); err != nil {
		writeError(w, http.StatusNotFound,
			"this server carries no "+filename+" binary for "+platform.wire())
		return
	}
	serveBinary(w, r, filename, embedded)
}

func (s *apiServer) HandleWardenBinaryApiWardenBinaryGet(w http.ResponseWriter, r *http.Request, params HandleWardenBinaryApiWardenBinaryGetParams) {
	s.serveBinaryFor(w, r, "ocwarden", requestedBinPlatform(params.Os, params.Arch))
}

func (s *apiServer) HandleAgentBinaryApiAgentBinaryGet(w http.ResponseWriter, r *http.Request, params HandleAgentBinaryApiAgentBinaryGetParams) {
	s.serveBinaryFor(w, r, "ocagent", requestedBinPlatform(params.Os, params.Arch))
}

func (s *apiServer) HandleBinariesSignatureApiBinariesSignatureGet(w http.ResponseWriter, r *http.Request) {
	// On the 404 as well: a cache on the way that kept either answer would make
	// every machine refuse the station's next programs.
	w.Header().Set("Cache-Control", "no-store")
	signed, err := fs.ReadFile(s.bindistRoot(), shared.MembersSignatureFile)
	if err != nil {
		writeError(w, http.StatusNotFound, "this server was built without a signed list of its member programs")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = w.Write(signed)
}

// machineDirectory resolves what a member row names as its machine — a roster
// id, or the self-reported name of a connection the server has no id for — to a
// roster id, so two spellings of one machine never read as a move.
type machineDirectory struct {
	aliases map[string]string
	display map[string]string
	byName  map[string]string
}

func newMachineDirectory(members []Member, aliases map[string]string) machineDirectory {
	dir := machineDirectory{aliases: aliases, display: map[string]string{}, byName: map[string]string{}}
	for _, m := range members {
		if m.Kind != machineKind || m.RosterStatus != RosterStatusActive {
			continue
		}
		display := aliases[m.ID]
		if display == "" {
			display = m.Name
		}
		if display == "" {
			display = m.ID
		}
		dir.display[m.ID] = display
		dir.byName[display] = m.ID
	}
	return dir
}

func (s *apiServer) loadMachineDirectory() (machineDirectory, error) {
	members, err := s.dal.ListMembers()
	if err != nil {
		return machineDirectory{}, err
	}
	aliases, err := s.dal.MachineDisplayNames()
	if err != nil {
		return machineDirectory{}, err
	}
	return newMachineDirectory(members, aliases), nil
}

func (d machineDirectory) resolve(ref string) string {
	if _, ok := d.display[ref]; ok {
		return ref
	}
	if id, ok := d.byName[ref]; ok {
		return id
	}
	return ref
}

func (d machineDirectory) name(id string) string {
	if display := d.display[id]; display != "" {
		return display
	}
	return id
}

type runtimeLoginPair struct {
	machine string
	runtime string
	pending bool
}

// runtimeLoginPairs mirrors the detail panels' 機器 / AI 執行環境 cells: the
// pair on screen now, and the pair a pending machine or runtime change lands
// on. Machine arguments are raw row values; configured is the owner's runtime.
func runtimeLoginPairs(dir machineDirectory, current, desired, reported, configured, actual string) []runtimeLoginPair {
	current = dir.resolve(current)
	desired = dir.resolve(desired)
	reported = dir.resolve(reported)
	configured = NormalizeRuntime(configured)
	var pairs []runtimeLoginPair
	if current != "" && actual != "" {
		pairs = append(pairs, runtimeLoginPair{machine: current, runtime: actual})
	}
	machinePending := desired != "" && reported != "" && desired != reported
	runtimePending := actual != "" && configured != actual
	if !machinePending && !runtimePending {
		return pairs
	}
	pending := runtimeLoginPair{machine: current, runtime: actual, pending: true}
	if machinePending {
		pending.machine = desired
	}
	if runtimePending {
		pending.runtime = configured
	}
	if pending.machine != "" && pending.runtime != "" {
		pairs = append(pairs, pending)
	}
	return pairs
}

func (s *apiServer) runtimeLoginWarnings(dir machineDirectory, pairs []runtimeLoginPair) []RuntimeLoginWarningDTO {
	out := []RuntimeLoginWarningDTO{}
	now := nowSecs()
	for _, p := range pairs {
		if !s.runtimeReportedLoggedOut(p.machine, p.runtime, now) {
			continue
		}
		out = append(out, RuntimeLoginWarningDTO{
			MachineId:   p.machine,
			MachineName: dir.name(p.machine),
			Pending:     p.pending,
			Runtime:     RuntimeLoginWarningDTORuntime(p.runtime),
		})
	}
	return out
}

func staffShowsMachine(presence string) bool {
	return presence == MemberPresenceOnline || presence == MemberPresenceWaking ||
		presence == MemberPresenceStopping
}

func (s *apiServer) staffLoginPairs(dir machineDirectory, m Member, observed, presence string) []runtimeLoginPair {
	current := ""
	if staffShowsMachine(presence) {
		current = observed
	}
	reported := observed
	if reported == "" {
		reported = m.LastMachineID
	}
	return runtimeLoginPairs(dir, current, m.DesiredMachineID, reported, m.Runtime, m.ActualRuntime)
}

func workerLoginPairs(dir machineDirectory, w OutsourceWorker, observed string) []runtimeLoginPair {
	reported := observed
	if reported == "" {
		reported = w.LastMachineID
	}
	return runtimeLoginPairs(dir, observed, w.DesiredMachineID, reported, w.Runtime, w.ActualRuntime)
}

// workerObservedMachine is the machine the worker panel's 機器 cell names.
// workerSpawnObs is in-memory: a server re-exec forgets it and a healthy worker
// is never re-dispatched, so it falls back to the restart-proof observed host.
func (s *apiServer) workerObservedMachine(workerID string, tele map[string]any) string {
	if spawnTarget, _ := s.workerSpawnObs(workerID); spawnTarget != "" {
		return spawnTarget
	}
	return s.observedWorkerHost(workerID, tele)
}

func loginStatesOf(entry map[string]any) map[string]*bool {
	out := map[string]*bool{}
	runtimes, _ := entry["runtimes"].(map[string]any)
	for _, name := range []string{RuntimeClaude, RuntimeCodex} {
		capability, _ := runtimes[name].(map[string]any)
		if v, ok := capability["logged_in"].(bool); ok {
			out[name] = &v
		}
	}
	return out
}

func anyLoggedOut(states map[string]*bool) bool {
	for _, v := range states {
		if v != nil && !*v {
			return true
		}
	}
	return false
}

func loginStatesDiffer(a, b map[string]*bool) bool {
	for _, name := range []string{RuntimeClaude, RuntimeCodex} {
		x, y := a[name], b[name]
		if (x == nil) != (y == nil) || (x != nil && *x != *y) {
			return true
		}
	}
	return false
}

// loginPairsOf answers the row a member patch is published for and the pairs
// its runtime_login_warnings read; listed=false for a row the roster does not
// show.
func (s *apiServer) loginPairsOf(dir machineDirectory, m Member) (Member, []runtimeLoginPair, bool) {
	if m.RosterStatus == RosterStatusRemoved || m.Kind == machineKind {
		return m, nil, false
	}
	if m.Kind == KindOutsource {
		w := workerFromMember(m)
		if w.Status == WorkerStatusReleased {
			return m, nil, false
		}
		return memberFromWorker(w), workerLoginPairs(dir, w, s.workerObservedMachine(w.ID, s.telemetry.Get(w.ID))), true
	}
	return m, s.staffLoginPairs(dir, m, s.observedHost(m),
		PresenceState(m, nowSecs(), s.hub.IsOnline(m.ID))), true
}

// publishLoginPairsOn refreshes every roster row whose runtime_login_warnings
// can read this machine: the warnings are derived, so no row write announces
// the change on its own.
func (s *apiServer) publishLoginPairsOn(machineID, trigger string) {
	members, err := s.dal.ListMembers()
	if err != nil {
		return
	}
	aliases, err := s.dal.MachineDisplayNames()
	if err != nil {
		return
	}
	dir := newMachineDirectory(members, aliases)
	for _, m := range members {
		row, pairs, listed := s.loginPairsOf(dir, m)
		if !listed {
			continue
		}
		for _, p := range pairs {
			if p.machine == machineID {
				s.publishMemberOwnerOnly(row, trigger)
				break
			}
		}
	}
}
