package main

// Trap: the channel's TLS handshake demands a REGISTERED client key, and a new
// machine has none. Only a connection that offers nothing but shared.ChannelJoinALPN
// may present an unknown key, and it reaches nothing but POST
// /api/machines/channel-join (channelGateway.serveJoin). The key registered is
// the handshake's peer key, never a body field, so a code cannot be spent on
// somebody else's key. Join codes live in their own store: a claim code
// (mintable by admin agents, sent in plaintext by the legacy install.sh) must
// not work here.

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	channelJoinPath = "/api/machines/channel-join"

	installCommandNeedsChannelMsg = "while enforce mode is on, generate the install command from a browser that has joined the encrypted channel"
	installCommandOneTargetMsg    = "give exactly one of display_name (a new machine) or machine_id (reinstall an existing machine)"
	noWardenBinaryMsg             = "ocwarden binary is not available (no embedded copy in this server build)"
	channelJoinDirectMsg          = "a join code is only accepted inside a join connection of the encrypted channel"
	channelJoinKeyInUseMsg        = "this client key is already registered to another identity; run the install command again so the warden makes a fresh key"
)

// The platforms the install script supports, in the order the script's case
// statement lists them, with the `uname -s`-`uname -m` spellings of each.
var installPlatforms = []struct {
	plat   binPlatform
	unames string
}{
	{binPlatform{os: "darwin", arch: "arm64"}, "Darwin-arm64"},
	{binPlatform{os: "linux", arch: "amd64"}, "Linux-x86_64|Linux-amd64"},
	{binPlatform{os: "linux", arch: "arm64"}, "Linux-aarch64|Linux-arm64"},
}

// The address goes into a pasted command and into shell source; only these
// characters may come from the request's Host.
var installBaseSafe = regexp.MustCompile(`^https?://[A-Za-z0-9.\-]+(:[0-9]+)?$|^https?://\[[0-9A-Fa-f:]+\](:[0-9]+)?$`)

type channelJoinPeerKey struct{}

// channelJoinPeer marks a request that arrived on a join connection, carrying
// the (unregistered) key the handshake proved. Deliberately a different type
// from channelPeer: nothing that trusts requestViaChannel may ever see an
// unregistered key.
type channelJoinPeer struct {
	SPKI []byte
}

func channelJoinPeerFrom(r *http.Request) (channelJoinPeer, bool) {
	p, ok := r.Context().Value(channelJoinPeerKey{}).(channelJoinPeer)
	return p, ok
}

func (s *apiServer) wardenFullHashes() map[string]string {
	out := map[string]string{}
	root := s.bindistRoot()
	for _, p := range installPlatforms {
		data, err := fs.ReadFile(bindistPlatformFS(root, p.plat), "ocwarden")
		if err != nil || len(data) == 0 {
			continue
		}
		sum := sha256.Sum256(data)
		out[p.plat.dir()] = hex.EncodeToString(sum[:])
	}
	return out
}

// installBaseURL answers 422 itself when the address may not go into shell
// source; GET /install-machine.sh is public, so anyone can name any Host.
func installBaseURL(w http.ResponseWriter, r *http.Request) (string, bool) {
	base := requestBaseURL(r)
	if !installBaseSafe.MatchString(base) {
		writeError(w, http.StatusUnprocessableEntity, "this station's address cannot be written into a shell command: "+base)
		return "", false
	}
	return base, true
}

// buildMachineInstallScript is what GET /install-machine.sh serves. Trap: sh
// reads it from standard input and runs each command as soon as it has parsed
// it. Keep everything, the call to main included, inside the one { } group: a
// call left outside it lets a download cut just before the call exit 0 having
// done nothing. A child's standard input is the pipe the script arrives on:
// give any child that reads it </dev/null.
func buildMachineInstallScript(base, namespace string, hashes map[string]string) string {
	var cases strings.Builder
	for _, p := range installPlatforms {
		if h, ok := hashes[p.plat.dir()]; ok {
			cases.WriteString("  " + p.unames + ") OS=" + p.plat.os + " ARCH=" + p.plat.arch + " WARDEN_SHA256=" + h + " ;;\n")
		}
	}
	return `#!/bin/sh
{
# OffiCraft new-machine installer. The install command from the console pipes
# this file into sh. The whole file is one { } group, ending with the call to
# main, and sh runs none of it until it has read the closing brace: a download
# cut short is a syntax error and runs nothing.
set -eu

main() {
BASE='` + base + `' NAMESPACE='` + namespace + `'
SERVER_KEY= JOIN_CODE=
while [ $# -gt 1 ]; do
  case "$1" in
  --server-key) SERVER_KEY=$2 ;;
  --join-code) JOIN_CODE=$2 ;;
  *) break ;;
  esac
  shift 2
done
if [ $# -ne 0 ] || [ -z "$SERVER_KEY" ] || [ -z "$JOIN_CODE" ]; then
  echo "OffiCraft: wrong parameters; copy a new install command from the console" >&2
  exit 2
fi

case "$(uname -s)-$(uname -m)" in
` + cases.String() + `  *) echo "OffiCraft: no warden for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac

` + tmuxInstallSteps + `for tool in tmux curl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Error: $tool is required, please install it first" >&2
    echo "Fix: install it, then run this command again (its join code was not used):" >&2
    echo "  macOS:  brew install $tool" >&2
    echo "  Linux:  sudo apt-get install -y $tool (or your distro package manager)" >&2
    exit 1
  fi
done

DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT
curl -fsSL "$BASE/api/warden/binary?os=$OS&arch=$ARCH" -o "$DIR/ocwarden" </dev/null
GOT=$( (shasum -a 256 "$DIR/ocwarden" 2>/dev/null || sha256sum "$DIR/ocwarden") | cut -d" " -f1)
if [ "$GOT" != "$WARDEN_SHA256" ]; then
  echo "OffiCraft: the downloaded warden does not match the hash in the install script; NOT running it. Copy a new install command from the console." >&2
  exit 1
fi
chmod +x "$DIR/ocwarden"
if [ -n "$NAMESPACE" ]; then
  export OC_NAMESPACE="$NAMESPACE"
else
  # A leftover value in this shell would pick another station.
  unset OC_NAMESPACE
  set -- --canonical
fi
"$DIR/ocwarden" install --force "$@" --base "$BASE" --server-key "$SERVER_KEY" --join-code "$JOIN_CODE" </dev/null
}

main "$@"
}
`
}

// buildChannelInstallCommand is pasted into an interactive zsh or bash: the
// address is quoted because zsh globs an IPv6 "[".
func buildChannelInstallCommand(base, serverKeySHA, code string) string {
	return `curl -fsSL '` + base + `/install-machine.sh' | sh -s -- --server-key ` + serverKeySHA + ` --join-code ` + code
}

func (s *apiServer) HandleInstallMachineScriptInstallMachineShGet(w http.ResponseWriter, r *http.Request) {
	base, ok := installBaseURL(w, r)
	if !ok {
		return
	}
	hashes := s.wardenFullHashes()
	if len(hashes) == 0 {
		writeError(w, http.StatusServiceUnavailable, noWardenBinaryMsg)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	// A relay that kept a copy would hand out the previous build's warden
	// hashes, and every install would refuse the warden.
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(buildMachineInstallScript(base, s.namespace, hashes)))
}

func (s *apiServer) HandleMachineInstallCommandApiMachinesInstallCommandPost(w http.ResponseWriter, r *http.Request) {
	if s.channelEnforceOn() && !requestViaChannel(r) {
		writeError(w, http.StatusConflict, installCommandNeedsChannelMsg)
		return
	}
	var body MachineInstallCommandDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	name := ""
	if body.DisplayName != nil {
		name = trimString(*body.DisplayName)
	}
	machineRef := ""
	if body.MachineId != nil {
		machineRef = strings.TrimSpace(*body.MachineId)
	}
	if (name == "") == (machineRef == "") {
		writeError(w, http.StatusUnprocessableEntity, installCommandOneTargetMsg)
		return
	}
	if nameHasLineBreak(name) {
		writeError(w, http.StatusUnprocessableEntity, nameLineBreakMsg)
		return
	}
	if s.channelID == nil || s.channelJoinCodes == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	base, ok := installBaseURL(w, r)
	if !ok {
		return
	}
	hashes := s.wardenFullHashes()
	if len(hashes) == 0 {
		writeError(w, http.StatusServiceUnavailable, noWardenBinaryMsg)
		return
	}
	var machine Member
	if machineRef != "" {
		m, err := s.resolveMachine(machineRef)
		if err != nil {
			writeResolveError(w, err, "machine", machineRef)
			return
		}
		if err := s.clearResidualUninstall(m, requestTrigger(r)); err != nil {
			internalError(w, err)
			return
		}
		machine = *m
	} else {
		machine = Member{
			ID: "m-" + newHexID(12), Name: name, Kind: machineKind,
			DesiredState: DesiredStateOffline, Effort: "medium", RosterStatus: RosterStatusActive,
		}
		if err := s.dal.inTx(func(tx *writeTx) error {
			if err := createMemberRowOn(tx, machine); err != nil {
				return err
			}
			return putMachineAliasOn(tx, MachineAlias{MachineID: machine.ID, DisplayName: name})
		}); err != nil {
			internalError(w, err)
			return
		}
		s.publishMemberPatch(machine, requestTrigger(r))
	}
	code, err := s.channelJoinCodes.mint(machine.ID, time.Now())
	if err != nil {
		internalError(w, err)
		return
	}
	keySHA := channelKeyFingerprint(s.channelID.spki)
	writeJSON(w, http.StatusOK, MachineInstallCommandResultDTO{
		MachineId:       machine.ID,
		Command:         buildChannelInstallCommand(base, keySHA, code),
		JoinCode:        code,
		ExpiresIn:       int(machineClaimTTLSecs),
		ServerKeySha256: keySHA,
		WardenSha256:    hashes,
	})
}

// One message for unknown, expired and used codes and for a machine deleted
// since, as for the claim code: telling them apart would be a guessing oracle.
const joinCodeDeniedMsg = "join code is invalid, expired, or already used — copy a new install command from the console " +
	"(Monitor › Machines; a machine deleted there has to be added again first)"

func (s *apiServer) HandleChannelJoinApiMachinesChannelJoinPost(w http.ResponseWriter, r *http.Request) {
	peer, ok := channelJoinPeerFrom(r)
	if !ok {
		writeError(w, http.StatusConflict, channelJoinDirectMsg)
		return
	}
	var body ChannelJoinDTO
	if !decodeJSONBodyRequired(w, r, &body, "join_code") {
		return
	}
	if s.channelJoinCodes == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	machineID, ok := s.channelJoinCodes.take(body.JoinCode, time.Now())
	if !ok {
		writeError(w, http.StatusUnauthorized, joinCodeDeniedMsg)
		return
	}
	machine, err := s.resolveMachine(machineID)
	if err != nil {
		writeError(w, http.StatusUnauthorized, joinCodeDeniedMsg)
		return
	}
	label := ""
	if body.Label != nil {
		label = truncateRunes(strings.TrimSpace(*body.Label), channelKeyLabelMaxRunes)
	}
	key, inUse, err := s.dal.replaceMachineChannelKey(machine.ID, peer.SPKI, label, nowSecs())
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusUnauthorized, joinCodeDeniedMsg)
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	if inUse {
		writeError(w, http.StatusConflict, channelJoinKeyInUseMsg)
		return
	}
	log.Printf("[channel] machine %s joined with a join code; key %s (%s…) replaces any earlier key",
		machine.ID, key.ID, channelKeyFingerprint(peer.SPKI)[:16])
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
