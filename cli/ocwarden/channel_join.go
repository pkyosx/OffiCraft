package main

// The join code is sent only after the station proved it holds the key whose
// full SHA-256 the Owner copied into the install command, so whoever relays the
// WebSocket never sees it.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"shared"
	"strings"
	"time"

	"github.com/coder/websocket"
)

const (
	channelJoinPath    = "/api/machines/channel-join"
	channelJoinTimeout = 30 * time.Second
)

var errJoinServerKeyMismatch = errors.New("server identity mismatch: the station did not present the key named by --server-key; " +
	"the join code was NOT sent. Check that you copied the whole install command from this station's console")

const installUsage = `usage: ocwarden install [--force] [--canonical] [--base <url> --server-key <sha256> --join-code <code>]
  Installs and starts the warden service on this machine (launchd on macOS, systemd --user on Linux).
  --force       replace a warden already installed here, also one that belongs to another machine.
                An install with a join code always does.
  --canonical   this warden is the main station's. For another station set OC_NAMESPACE=<name>. A warden
                run from a station's warden folder needs neither.
  --base        the station's address.
  --server-key  the 64-hex SHA-256 of the station's identity key.
  --join-code   the one-time code from the console (or set OC_JOIN_CODE).
  --base, --server-key and the join code go together. Without them, set OC_BASE and OC_TOKEN.
  -h, --help    print this and install nothing.
`

type installArgs struct {
	force     bool
	canonical bool
	base      string
	serverKey string
	joinCode  string
}

// The join code may come as OC_JOIN_CODE instead of --join-code, the way
// OC_TOKEN carries the classic install's credential: a process's arguments are
// readable by every account on the host, its environment is not.
func parseInstallArgs(args []string, env func(string) string) (installArgs, error) {
	var a installArgs
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, val, hasVal := strings.Cut(strings.TrimLeft(arg, "-"), "=")
		if !strings.HasPrefix(arg, "-") {
			return a, fmt.Errorf("unexpected argument %q", arg)
		}
		if name == "force" && !hasVal {
			a.force = true
			continue
		}
		if name == "canonical" && !hasVal {
			a.canonical = true
			continue
		}
		var dst *string
		switch name {
		case "base":
			dst = &a.base
		case "server-key":
			dst = &a.serverKey
		case "join-code":
			dst = &a.joinCode
		default:
			return a, fmt.Errorf("unknown flag %q", arg)
		}
		if !hasVal {
			if i+1 >= len(args) {
				return a, fmt.Errorf("%s needs a value", arg)
			}
			i++
			val = args[i]
		}
		*dst = val
	}
	// Only next to the flags it goes with: a leftover OC_JOIN_CODE must not make
	// an install with OC_BASE and OC_TOKEN fail.
	if a.joinCode == "" && (a.base != "" || a.serverKey != "") {
		a.joinCode = env("OC_JOIN_CODE")
	}
	set := 0
	for _, v := range []string{a.base, a.serverKey, a.joinCode} {
		if v != "" {
			set++
		}
	}
	if set != 0 && set != 3 {
		return a, errors.New("--base, --server-key and --join-code (or OC_JOIN_CODE) go together (copy the whole install command)")
	}
	return a, nil
}

// parsePinnedServerKey takes the full SHA-256 (64 hex) of the station's
// identity key. A shorter fingerprint is refused on purpose: a truncated
// digest is something a key-grinding attacker can match.
func parsePinnedServerKey(s string) ([]byte, error) {
	s = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(s)), "sha256:")
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != sha256.Size {
		return nil, errors.New("--server-key must be the 64-hex SHA-256 of the station's identity key")
	}
	return b, nil
}

// joinTLSConfig offers only the join protocol and accepts the station only if
// the SHA-256 of its whole public key equals the pinned digest. *gotSPKI
// receives that key for remembering after a successful join.
func joinTLSConfig(cert tls.Certificate, pinnedSHA []byte, gotSPKI *[]byte) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		MaxVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // replaced by the digest comparison below; no CA is involved
		NextProtos:         []string{shared.ChannelJoinALPN},
		ServerName:         shared.ChannelServerName,
		Certificates:       []tls.Certificate{cert},
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errJoinServerKeyMismatch
			}
			spki := cs.PeerCertificates[0].RawSubjectPublicKeyInfo
			sum := sha256.Sum256(spki)
			if subtle.ConstantTimeCompare(sum[:], pinnedSHA) != 1 {
				return errJoinServerKeyMismatch
			}
			if cs.NegotiatedProtocol != shared.ChannelJoinALPN {
				return errors.New("the station does not accept joining with an install command (upgrade the station)")
			}
			*gotSPKI = append([]byte(nil), spki...)
			return nil
		},
	}
}

type joinResult struct {
	Token     string `json:"token"`
	MachineID string `json:"machine_id"`
}

// joinDial opens the byte pipe under the join connection; a seam for tests.
var joinDial = func(ctx context.Context, base string) (net.Conn, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	wsURL, err := channelWebSocketURL(u)
	if err != nil {
		return nil, fmt.Errorf("--base %q: %w", base, err)
	}
	c, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPClient: directHTTPClient})
	if err != nil {
		code := 0
		if resp != nil {
			code = resp.StatusCode
		}
		return nil, fmt.Errorf("encrypted channel unavailable (websocket HTTP %d): %w", code, err)
	}
	// No SetReadLimit: see channelDialer.dial.
	wsCtx, cancel := context.WithCancel(context.Background())
	return &cancelOnClose{Conn: websocket.NetConn(wsCtx, c, websocket.MessageBinary), cancel: cancel}, nil
}

// joinWithCode registers a FRESH key for this machine (a reinstall must not
// reuse a key the station refused) and, only on success, replaces the key and
// the remembered station key in dir.
func joinWithCode(base string, pinnedSHA []byte, code, label, dir string) (joinResult, error) {
	var out joinResult
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return out, err
	}
	cert, err := selfSignedCert(key)
	if err != nil {
		return out, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), channelJoinTimeout)
	defer cancel()
	raw, err := joinDial(ctx, base)
	if err != nil {
		return out, err
	}
	var serverSPKI []byte
	tc := tls.Client(raw, joinTLSConfig(cert, pinnedSHA, &serverSPKI))
	defer tc.Close()
	if dl, ok := ctx.Deadline(); ok {
		_ = tc.SetDeadline(dl)
	}
	if err := tc.HandshakeContext(ctx); err != nil {
		if errors.Is(err, errJoinServerKeyMismatch) {
			return out, errJoinServerKeyMismatch
		}
		return out, fmt.Errorf("encrypted channel handshake failed: %w", err)
	}
	body, _ := json.Marshal(map[string]string{"join_code": code, "label": label})
	req, err := http.NewRequest(http.MethodPost, "https://"+shared.ChannelServerName+channelJoinPath, bytes.NewReader(body))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	req.Close = true
	if err := req.Write(tc); err != nil {
		return out, err
	}
	resp, err := http.ReadResponse(bufio.NewReader(tc), req)
	if err != nil {
		return out, fmt.Errorf("join: %w", err)
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return out, fmt.Errorf("the station refused the join (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(rb)))
	}
	if err := json.Unmarshal(rb, &out); err != nil || out.Token == "" || out.MachineID == "" {
		return joinResult{}, fmt.Errorf("the station answered no usable credential")
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return joinResult{}, err
	}
	if err := writeJoinedChannelFiles(dir, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), serverSPKI); err != nil {
		return joinResult{}, err
	}
	return out, nil
}

// writeJoinedChannelFiles puts the freshly registered key in place and drops
// the mark of an earlier refused key, under the lock a warden still running
// with the old key takes to set its refused key aside.
func writeJoinedChannelFiles(dir string, keyPEM, serverSPKI []byte) error {
	unlock, err := lockChannelDir(dir)
	if err != nil {
		return err
	}
	defer unlock()
	if err := replaceOwnerOnly(filepath.Join(dir, channelKeyFile), keyPEM); err != nil {
		return err
	}
	if err := replaceOwnerOnly(filepath.Join(dir, channelServerFile), []byte(base64.StdEncoding.EncodeToString(serverSPKI)+"\n")); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(dir, channelRevokedFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	joinedKeyWrittenBeforeUnlock()
	return nil
}

// replaceOwnerOnly is the one place a channel key file is overwritten: the
// join code just made the new key this machine's only registered one.
func replaceOwnerOnly(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	_ = os.Remove(tmp)
	if err := writeOwnerOnlyExclusive(tmp, data); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// installWithJoin: the checks that need no station first, so a machine that
// cannot take the warden keeps its join code unspent and registers no key;
// then the join (the code is the only credential); then the ordinary install
// with the credential the join answered. The ocagent download rides the
// freshly joined channel, so nothing fetched through the relay runs unverified.
func installWithJoin(env func(string) string, out io.Writer, a installArgs) int {
	u, err := url.Parse(a.base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		fmt.Fprintf(out, "[ocwarden install] FATAL: --base %q is not an http(s) station address\n", a.base)
		return 2
	}
	base := strings.TrimRight(a.base, "/")
	pinned, err := parsePinnedServerKey(a.serverKey)
	if err != nil {
		fmt.Fprintf(out, "[ocwarden install] FATAL: %v\n", err)
		return 2
	}
	baseEnv := func(k string) string {
		if k == "OC_BASE" {
			return base
		}
		return env(k)
	}
	i, p, ok := newInstall(baseEnv, out, true, false)
	if ok {
		i.joining = true
		if err := i.preflight(&p); err != nil {
			i.errf("%v", err)
			ok = false
		}
	}
	if !ok {
		fmt.Fprintln(out, joinCodeUnusedMsg)
		return 1
	}
	// Not channelDirFor: a member's environment carries the OC_WARDEN_TOKFILE of
	// the warden that started it, whose key this install would replace.
	dir := filepath.Dir(p.tokfile)
	host, _ := os.Hostname()
	res, err := joinWithCode(base, pinned, a.joinCode, host, dir)
	if err != nil {
		fmt.Fprintf(out, "[ocwarden install] FATAL: joining the station failed: %v\n", err)
		fmt.Fprintln(out, "[ocwarden install] Get a fresh install command from the console (Monitor › Machines) and run it again; a join code works once, for 10 minutes.")
		return 1
	}
	fmt.Fprintf(out, "[ocwarden install] joined the station as machine %s; station key remembered in %s\n", res.MachineID, filepath.Join(dir, channelServerFile))
	agentTransport, err := joinedChannelTransport(base, dir)
	if err != nil {
		fmt.Fprintf(out, "[ocwarden install] FATAL: cannot open the encrypted channel after joining: %v\n", err)
		fmt.Fprintf(out, joinedButNotInstalledMsg+"\n", res.MachineID)
		return 1
	}
	p.ocToken = res.Token
	i.agentGet = httpGetter(&http.Client{Transport: agentTransport, Timeout: selfUpdateRequestBudget}, base, res.Token)
	if err := i.installSteps(p); err != nil {
		i.errf("%v", err)
		fmt.Fprintf(out, joinedButNotInstalledMsg+"\n", res.MachineID)
		return 1
	}
	return 0
}

// loadJoinedChannelState is a seam for tests: right after a join wrote them,
// the channel files fail to load only on a broken disk.
var loadJoinedChannelState = loadChannelState

func joinedChannelTransport(base, dir string) (http.RoundTripper, error) {
	st, err := loadJoinedChannelState(dir)
	if err != nil {
		return nil, err
	}
	d, err := newChannelDialer(base, st, nil)
	if err != nil {
		return nil, err
	}
	t := &http.Transport{}
	d.route(t)
	return t, nil
}

const joinCodeUnusedMsg = "[ocwarden install] The join code in this command was NOT used and this machine registered nothing with the station: " +
	"once the problem above is fixed, run the same command again (it works until 10 minutes after it was generated, unless the station restarts before then) or get a fresh one from the console (Monitor › Machines)."

const joinedButNotInstalledMsg = "[ocwarden install] This machine HAS joined the station as machine %s: its new key is registered there and the join code in this command is used up, so running this command again fails. " +
	"The install stopped at the error above, so the warden may not be running. " +
	"Fix the problem, then get a fresh install command from the console (Monitor › Machines, \"Install\" in this machine's menu, \"Reinstall\" while it is online) and run it; it replaces this key with a new one."
