package main

// Trap: the channel's TLS handshake demands a REGISTERED client key, and a new
// machine has none. Only a connection that offers nothing but channelJoinALPN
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
	channelJoinALPN = "officraft-join/1"
	channelJoinPath = "/api/machines/channel-join"

	installCommandNeedsChannelMsg = "while enforce mode is on, generate the install command from a browser that has joined the encrypted channel"
	installCommandOneTargetMsg    = "give exactly one of display_name (a new machine) or machine_id (reinstall an existing machine)"
	channelJoinDirectMsg          = "a join code is only accepted inside a join connection of the encrypted channel"
	channelJoinKeyInUseMsg        = "this client key is already registered to another identity; run the install command again so the warden makes a fresh key"
)

// The platforms the install command supports, in the order the command's case
// statement lists them, with the `uname -s`-`uname -m` spellings of each.
var installPlatforms = []struct {
	plat   binPlatform
	unames string
}{
	{binPlatform{os: "darwin", arch: "arm64"}, "Darwin-arm64"},
	{binPlatform{os: "linux", arch: "amd64"}, "Linux-x86_64|Linux-amd64"},
	{binPlatform{os: "linux", arch: "arm64"}, "Linux-aarch64|Linux-arm64"},
}

// The command is pasted into a shell; only these characters may come from the
// request's Host.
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

// buildChannelInstallCommand: the only unverified thing it runs is its own
// text. The binary it downloads (through whatever relay) is executed only
// after its SHA-256 matched the hash embedded here.
func buildChannelInstallCommand(base, serverKeySHA, code, namespace string, hashes map[string]string) string {
	var cases strings.Builder
	for _, p := range installPlatforms {
		h, ok := hashes[p.plat.dir()]
		if !ok {
			continue
		}
		cases.WriteString(p.unames + ") O=" + p.plat.os + " A=" + p.plat.arch + " H=" + h + ";; ")
	}
	ns := ""
	if namespace != "" {
		ns = "OC_NAMESPACE=" + namespace + " "
	}
	return "sh -c 'set -eu; B=" + base + "; K=" + serverKeySHA + "; C=" + code + "; " +
		`case "$(uname -s)-$(uname -m)" in ` + cases.String() +
		`*) echo "OffiCraft: no warden for $(uname -s) $(uname -m)" >&2; exit 1;; esac; ` +
		installCommandPrereqs +
		`D=$(mktemp -d); curl -fsSL "$B/api/warden/binary?os=$O&arch=$A" -o "$D/ocwarden"; ` +
		`S=$( (shasum -a 256 "$D/ocwarden" 2>/dev/null || sha256sum "$D/ocwarden") | cut -d" " -f1); ` +
		`if [ "$S" != "$H" ]; then echo "OffiCraft: the downloaded warden does not match the hash in this command; NOT running it" >&2; rm -rf "$D"; exit 1; fi; ` +
		`chmod +x "$D/ocwarden"; R=0; ` + ns + `"$D/ocwarden" install --force --base "$B" --server-key "$K" --join-code "$C" || R=$?; rm -rf "$D"; exit $R'`
}

// installCommandPrereqs is install.sh's tmux step (tmuxAutoInstall and the
// tool loop after it) for a command that runs inside sh -c '…', so it carries
// no single quote. It runs before the warden is fetched, so a machine without
// tmux keeps its join code unspent.
const installCommandPrereqs = `if ! command -v tmux >/dev/null 2>&1; then ` +
	`if command -v brew >/dev/null 2>&1; then echo "tmux not found — installing it with Homebrew..."; brew install tmux </dev/null || true; ` +
	`elif command -v apt-get >/dev/null 2>&1; then P=sudo; if [ "$(id -u)" = 0 ]; then P=; fi; ` +
	`echo "tmux not found — installing it with apt-get (sudo may ask for your Linux user password)..."; ` +
	`$P sh -c "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux" </dev/null >/dev/null || true; fi; fi; ` +
	`for T in tmux curl; do if ! command -v "$T" >/dev/null 2>&1; then ` +
	`echo "Error: $T is required, please install it first" >&2; ` +
	`echo "Fix: install it, then run this command again (its join code was not used):" >&2; ` +
	`echo "  macOS:  brew install $T" >&2; ` +
	`echo "  Linux:  sudo apt-get install -y $T (or your distro package manager)" >&2; exit 1; fi; done; `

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
	if s.channelID == nil || s.channelJoinCodes == nil {
		writeError(w, http.StatusServiceUnavailable, channelUnavailableMsg)
		return
	}
	base := requestBaseURL(r)
	if !installBaseSafe.MatchString(base) {
		writeError(w, http.StatusUnprocessableEntity, "this station's address cannot be written into a shell command: "+base)
		return
	}
	hashes := s.wardenFullHashes()
	if len(hashes) == 0 {
		writeError(w, http.StatusServiceUnavailable, "ocwarden binary is not available (no embedded copy in this server build)")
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
		Command:         buildChannelInstallCommand(base, keySHA, code, s.namespace, hashes),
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
