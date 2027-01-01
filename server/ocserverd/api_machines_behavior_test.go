package main

// api_machines_test.go — machine-lifecycle handler tests: the uninstall
// one-shot-intent hygiene on the install paths (先歸零再裝) and the
// actual-online delete gate. Handlers are invoked directly (auth lives on the
// route table, not in the handler bodies).

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// newMachinesTestServer wires an apiServer whose checkout root is an EMPTY
// temp dir: resolveOcwardenBinary answers 503 and no real `ocwarden install`
// can ever run on the test host.
func newMachinesTestServer(t *testing.T) *apiServer {
	t.Helper()
	db, err := openMigratedSQLite(t, filepath.Join(t.TempDir(), "machines-test.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	dal := NewDAL(db)
	if err := seedOutOfBox(dal); err != nil {
		t.Fatalf("seed: %v", err)
	}
	return newAPIServer(dal, NewHub(), singleKeyring([]byte("machines-test-secret")), 3600,
		assetRoot(t.TempDir()))
}

func putResidualUninstallWarden(t *testing.T, s *apiServer, id string) {
	t.Helper()
	putTestMember(t, s, Member{
		ID: id, Name: id, Kind: KindWarden, Effort: "medium",
		DesiredState: DesiredStateUninstall, RosterStatus: RosterStatusActive,
	})
}

func desiredStateOf(t *testing.T, s *apiServer, id string) string {
	t.Helper()
	m, err := s.dal.GetMember(id)
	if err != nil || m == nil {
		t.Fatalf("get member %s: %v", id, err)
	}
	return m.DesiredState
}

func TestHandleMachineBootCommand(t *testing.T) {
	t.Run("clears a residual uninstall intent before re-minting the installer", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putResidualUninstallWarden(t, s, "m-box")

		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/machines/m-box/boot-command", nil)
		s.HandleMachineBootCommandApiMachinesMachineIdBootCommandGet(rec, req, "m-box")
		if rec.Code != http.StatusOK {
			t.Fatalf("boot-command: %d %s", rec.Code, rec.Body.String())
		}
		if got := desiredStateOf(t, s, "m-box"); got != DesiredStateOffline {
			t.Fatalf("install path must zero the residual uninstall intent, got %q", got)
		}
	})

	t.Run("boot command embeds a fresh claim code, never the exec-token", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putResidualUninstallWarden(t, s, "m-box")

		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/machines/m-box/boot-command", nil)
		s.HandleMachineBootCommandApiMachinesMachineIdBootCommandGet(rec, req, "m-box")
		if rec.Code != http.StatusOK {
			t.Fatalf("boot-command: %d %s", rec.Code, rec.Body.String())
		}
		var dto bootCommandResultDTO
		if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if dto.ClaimCode == "" || dto.ClaimExpiresIn != machineClaimTTLSecs {
			t.Fatalf("claim_code/claim_expires_in missing or wrong: %+v", dto)
		}
		if !strings.Contains(dto.BootCommand, "/install.sh?code="+dto.ClaimCode) {
			t.Fatalf("boot command must carry the claim code: %q", dto.BootCommand)
		}
		if strings.Contains(dto.BootCommand, dto.Token) {
			t.Fatalf("boot command must never embed the exec-token: %q", dto.BootCommand)
		}
	})
}

func TestHandleBootstrapHere(t *testing.T) {
	t.Run("clears a residual uninstall intent before touching the installer", func(t *testing.T) {
		s := newMachinesTestServer(t)
		// ServerSelfHost, not m-box: bootstrap-here refuses any other target
		// outright (T-ce3d), so the intent-zeroing order is only observable on
		// the one machine this verb may act for.
		putResidualUninstallWarden(t, s, ServerSelfHost)

		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/machines/"+ServerSelfHost+"/bootstrap-here", nil)
		s.HandleBootstrapHereApiMachinesMachineIdBootstrapHerePost(rec, req, ServerSelfHost)
		// The empty test root carries no bin/ocwarden → 503; the intent zeroing
		// precedes the binary (先歸零再裝), so the residue is spent regardless.
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("expected 503 (no ocwarden binary in the test root): %d %s",
				rec.Code, rec.Body.String())
		}
		if got := desiredStateOf(t, s, ServerSelfHost); got != DesiredStateOffline {
			t.Fatalf("install path must zero the residual uninstall intent, got %q", got)
		}
	})
}

func TestResolveOcwardenBinaryFrom_Mainline(t *testing.T) {
	embedded := fstest.MapFS{
		"ocwarden":  {Data: []byte("embedded warden bytes")},
		"officraft": {Data: []byte("embedded fixed anchor bytes")},
	}

	// EMBED-ONLY (T-e731): a stale bin/ocwarden under the CWD must never shadow
	// the embed — disk-first once had bootstrap-here exec a frozen checkout's
	// stale warden (the third crash of the trilogy). The embed is always
	// materialized and run, disk copy or not. Mirrors serveBinary's download
	// path, already embed-only.
	t.Run("ignores a stale on-disk bin/ocwarden, materializes the embed", func(t *testing.T) {
		s := newMachinesTestServer(t)
		s.binCacheDir = filepath.Join(t.TempDir(), "cache-bin")
		binDir := filepath.Join(string(s.root), "bin")
		if err := os.MkdirAll(binDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(binDir, "ocwarden"), []byte("STALE disk warden"), 0o755); err != nil {
			t.Fatal(err)
		}
		got, err := s.resolveOcwardenBinaryFrom(embedded)
		if err != nil {
			t.Fatalf("resolveOcwardenBinaryFrom: %v", err)
		}
		if got != filepath.Join(s.binCacheDir, "ocwarden") {
			t.Fatalf("want the materialized cache path (never the stale disk path), got %q", got)
		}
		raw, _ := os.ReadFile(got)
		if string(raw) != "embedded warden bytes" {
			t.Fatalf("want the embed bytes to win over the stale disk copy, got %q", raw)
		}
	})

	t.Run("materializes the embed as an executable", func(t *testing.T) {
		s := newMachinesTestServer(t)
		s.binCacheDir = filepath.Join(t.TempDir(), "cache-bin")

		got, err := s.resolveOcwardenBinaryFrom(embedded)
		if err != nil {
			t.Fatalf("resolveOcwardenBinaryFrom: %v", err)
		}
		if got != filepath.Join(s.binCacheDir, "ocwarden") {
			t.Fatalf("want the cache path, got %q", got)
		}
		info, err := os.Stat(got)
		if err != nil {
			t.Fatalf("materialized file missing: %v", err)
		}
		if info.Mode().Perm()&0o111 == 0 {
			t.Fatalf("materialized binary must be executable, mode %v", info.Mode())
		}
		raw, _ := os.ReadFile(got)
		if string(raw) != "embedded warden bytes" {
			t.Fatalf("materialized bytes drifted: %q", raw)
		}
		anchor, err := os.ReadFile(filepath.Join(s.binCacheDir, "officraft"))
		if err != nil || string(anchor) != "embedded fixed anchor bytes" {
			t.Fatalf("anchor sibling = %q (%v), want embedded fixed anchor", anchor, err)
		}

		// Idempotent: a second resolve reuses the same path without error.
		again, err := s.resolveOcwardenBinaryFrom(embedded)
		if err != nil || again != got {
			t.Fatalf("second resolve must reuse the cache (%q, %v)", again, err)
		}
	})

	t.Run("errs without a cache dir or with an empty embed", func(t *testing.T) {
		s := newMachinesTestServer(t)
		if _, err := s.resolveOcwardenBinaryFrom(embedded); err == nil {
			t.Fatal("no binCacheDir configured must refuse the embed fallback")
		}
		s.binCacheDir = t.TempDir()
		if _, err := s.resolveOcwardenBinaryFrom(fstest.MapFS{}); err == nil {
			t.Fatal("disk miss + embed miss must err")
		}
	})
}

func TestServeBinary_Mainline(t *testing.T) {
	get := func(t *testing.T, embedded fs.FS) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/warden/binary", nil)
		serveBinary(rec, req, "ocwarden", embedded)
		return rec
	}

	t.Run("serves the embed bytes", func(t *testing.T) {
		rec := get(t, fstest.MapFS{"ocwarden": {Data: []byte("embed bytes")}})
		if rec.Code != http.StatusOK || rec.Body.String() != "embed bytes" {
			t.Fatalf("want the embed bytes: %d %q", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Content-Disposition"); !strings.Contains(got, "ocwarden") {
			t.Fatalf("attachment filename missing: %q", got)
		}
	})

	// embed-only, no disk override: even with a (stale) bin/ocwarden sitting in
	// the process CWD, the handler must deliver the embedded bytes — the disk
	// copy must never shadow the version-locked embed. This is the regression
	// guard for T-4c12 (prod was serving a stale on-disk ocagent).
	t.Run("disk copy in CWD never shadows the embed", func(t *testing.T) {
		dir := t.TempDir()
		// Lay down a fake stale bin/ocwarden under a temp CWD.
		binDir := filepath.Join(dir, "bin")
		if err := os.MkdirAll(binDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(binDir, "ocwarden"), []byte("STALE disk bytes"), 0o755); err != nil {
			t.Fatal(err)
		}
		t.Chdir(dir)

		rec := get(t, fstest.MapFS{"ocwarden": {Data: []byte("fresh embed bytes")}})
		if rec.Code != http.StatusOK || rec.Body.String() != "fresh embed bytes" {
			t.Fatalf("embed must win over the stale disk copy: %d %q", rec.Code, rec.Body.String())
		}
	})

	t.Run("503s when the embed is missing", func(t *testing.T) {
		rec := get(t, fstest.MapFS{})
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("want 503: %d %s", rec.Code, rec.Body.String())
		}
	})
}

// TestBuildInstallScript pins the install.sh bytes: the EMPTY namespace must
// reproduce the canonical script byte-for-byte (the zero-diff proof for the
// server's only namespace-bearing output), and a namespaced server prefixes
// ONLY the install line with OC_NAMESPACE.
func TestBuildInstallScript_Mainline(t *testing.T) {
	const base, token = "http://127.0.0.1:8770", "tok-abc.def.ghi"

	t.Run("empty namespace is byte-identical to the canonical script", func(t *testing.T) {
		want := `#!/usr/bin/env bash
# officraft — one-line remote warden installer (served by GET /install.sh).
# Usage: curl -fsSL '` + base + `/install.sh?token=<jwt>' | bash
set -euo pipefail

# Precheck: only the KEY tools the install truly needs (not an exhaustive audit).
#   tmux — the warden spawns each member's session through it (installed just
#          below through Homebrew or apt-get when one is available).
#   curl — used just below to pull the ocwarden binary.
# Each installer reads </dev/null: under curl | bash stdin is the rest of this
# script, and an installer that reads it would swallow every line after it.
if ! command -v tmux >/dev/null 2>&1; then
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
for tool in tmux curl; do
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
curl -fsSL "` + base + `/api/warden/binary" -o ocwarden
chmod +x ocwarden

# Install the warden with the server-templated identity. --force makes a re-install
# ALWAYS OVERWRITE any prior warden on the box (後裝永遠覆蓋前裝).
OC_NAMESPACE="" OC_BASE="` + base + `" OC_TOKEN="` + token + `" ./ocwarden install --force --canonical
`
		if got := buildInstallScript(base, token, ""); got != want {
			t.Fatalf("the main station's install.sh changed:\n--- got ---\n%s\n--- want ---\n%s", got, want)
		}
	})

	t.Run("a namespace changes only how the install line names the station", func(t *testing.T) {
		plain := buildInstallScript(base, token, "")
		got := buildInstallScript(base, token, "seth")
		wantLine := `OC_NAMESPACE="seth" OC_BASE="` + base + `" OC_TOKEN="` + token + `" ./ocwarden install --force`
		if !strings.Contains(got, wantLine) {
			t.Fatalf("namespaced install line missing %q:\n%s", wantLine, got)
		}
		if strings.Replace(got, `"seth"`, `""`, 1) != strings.Replace(plain, " --canonical", "", 1) {
			t.Fatalf("namespace must change nothing but how the install line names the station:\n%s", got)
		}
	})
}

// TestBuildInstallScriptWithCode pins the claim-code installer variant: the
// claim exchange runs BEFORE any download, sed joins the precheck, and the
// namespace prefixes only the install line (the token variant's contract).
func TestBuildInstallScriptWithCode_Mainline(t *testing.T) {
	const base, code = "http://127.0.0.1:8770", "one-time-code-abc"

	t.Run("the script carries the tool precheck, the claim body and its error messages", func(t *testing.T) {
		got := buildInstallScriptWithCode(base, code, "")
		if !strings.Contains(got, "for tool in tmux curl sed; do") {
			t.Fatalf("sed missing from the tool precheck:\n%s", got)
		}
		if !strings.Contains(got, "the install code was NOT consumed") {
			t.Fatalf("probe failure message must say the code survives:\n%s", got)
		}
		if !strings.Contains(got, `'{"code":"`+code+`"}'`) {
			t.Fatalf("claim code not templated into the claim body:\n%s", got)
		}
		for _, line := range []string{
			"Error: this install link has expired or was already used.",
			"Fix: go back to the 'Install machine' window and press the refresh icon (↻, 'Regenerate command') next to the command; if you do not see that icon, close the window and open it again (Monitor › Machines, 'Install' in this machine's menu) to get a new command, then run it.",
			"修正：回到「安裝機器」視窗按指令旁的重新產生圖示（↻）；如果沒有看到這個圖示，關掉視窗後到「監控 › 機器資訊」的機器選單按「安裝」重新開啟，取得新指令後再執行。",
			"brew install tmux </dev/null || true",
			`$oc_sudo sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux' </dev/null >/dev/null || true`,
			`echo "  macOS:  brew install $tool" >&2`,
			`echo "  Linux:  sudo apt-get install -y $tool (or your distro's package manager)" >&2`,
		} {
			if !strings.Contains(got, line) {
				t.Fatalf("plain-language failure line missing %q:\n%s", line, got)
			}
		}
		if !strings.Contains(got, `OC_NAMESPACE="" OC_BASE="`+base+`" OC_TOKEN="$OC_TOKEN" ./ocwarden install --force --canonical`) {
			t.Fatalf("install line must ride the claimed $OC_TOKEN:\n%s", got)
		}
	})

	t.Run("run on a machine, the script downloads the warden built for that machine's platform", func(t *testing.T) {
		for _, c := range []struct {
			kernel, machine, wantURL string
		}{
			{"Linux", "x86_64", base + "/api/warden/binary?os=linux&arch=amd64"},
			{"Linux", "aarch64", base + "/api/warden/binary?os=linux&arch=arm64"},
			{"Darwin", "arm64", base + "/api/warden/binary?os=darwin&arch=arm64"},
		} {
			run := runInstallScriptWithStubs(t, buildInstallScriptWithCode(base, code, ""), c.kernel, c.machine, "200")
			wantCurl := []string{
				"-sI -o /dev/null -w %{http_code} " + c.wantURL,
				"-fsS -X POST " + base + "/api/machines/claim -H Content-Type: application/json --data {\"code\":\"" + code + "\"}",
				"-fsSL " + c.wantURL + " -o ocwarden",
			}
			if run.err != nil || !reflect.DeepEqual(run.curl, wantCurl) || run.warden != "install --force --canonical" {
				t.Fatalf("%s %s: err=%v\ncurl=%q\nwant %q\nwarden=%q\noutput:\n%s",
					c.kernel, c.machine, run.err, run.curl, wantCurl, run.warden, run.output)
			}
		}
	})

	t.Run("on a machine without tmux, the script installs tmux through the package manager it finds", func(t *testing.T) {
		installsTmux := `#!/bin/sh
echo "$(basename "$0") $*" >>"$BIN/installer.log"
case "$*" in *install*tmux*) printf '#!/bin/sh\n' >"$BIN/tmux"; chmod +x "$BIN/tmux" ;; esac
`
		passThroughSudo := "#!/bin/sh\necho \"sudo $*\" >>\"$BIN/installer.log\"\nexec \"$@\"\n"
		for _, c := range []struct {
			name, kernel string
			stubs        map[string]string
			wantSay      string
		}{
			{"Homebrew", "Darwin", map[string]string{"tmux": "", "brew": installsTmux, "apt-get": "#!/bin/sh\nexit 1\n"},
				"tmux not found — installing it with Homebrew..."},
			{"apt-get", "Linux", map[string]string{"tmux": "", "apt-get": installsTmux, "sudo": passThroughSudo},
				"tmux not found — installing it with apt-get (sudo may ask for your Linux user password)..."},
		} {
			run := runInstallScriptWithStubs(t, buildInstallScriptWithCode(base, code, ""), c.kernel, "arm64", "200", c.stubs)
			if run.err != nil || run.warden != "install --force --canonical" || !strings.Contains(run.output, c.wantSay) {
				t.Fatalf("%s: err=%v warden=%q, want the install to finish after %q:\n%s", c.name, run.err, run.warden, c.wantSay, run.output)
			}
		}
	})

	t.Run("when tmux cannot be installed, the script stops with the install commands before claiming the code", func(t *testing.T) {
		run := runInstallScriptWithStubs(t, buildInstallScriptWithCode(base, code, ""), "Linux", "arm64", "200",
			map[string]string{"tmux": "", "apt-get": "#!/bin/sh\nexit 100\n", "sudo": "#!/bin/sh\nexec \"$@\"\n"})
		if run.err == nil || len(run.curl) != 0 || run.warden != "" ||
			!strings.Contains(run.output, "Error: tmux is required, please install it first") ||
			!strings.Contains(run.output, "sudo apt-get install -y tmux") {
			t.Fatalf("err=%v curl=%q warden=%q, want a stop with the tmux install commands and no curl:\n%s",
				run.err, run.curl, run.warden, run.output)
		}
	})

	t.Run("on a platform it cannot map, the script stops before touching the server", func(t *testing.T) {
		run := runInstallScriptWithStubs(t, buildInstallScriptWithCode(base, code, ""), "FreeBSD", "x86_64", "200")
		want := "Error: OffiCraft does not run on this machine (FreeBSD x86_64). It runs on macOS and Linux, on x86_64 or arm64.\n"
		if run.err == nil || len(run.curl) != 0 || run.warden != "" || run.output != want {
			t.Fatalf("err=%v curl=%q warden=%q output=%q, want a failure with %q and no curl",
				run.err, run.curl, run.warden, run.output, want)
		}
	})

	t.Run("when the server carries no warden for the platform, the script stops before the code is claimed", func(t *testing.T) {
		run := runInstallScriptWithStubs(t, buildInstallScriptWithCode(base, code, ""), "Linux", "aarch64", "404")
		wantCurl := []string{"-sI -o /dev/null -w %{http_code} " + base + "/api/warden/binary?os=linux&arch=arm64"}
		want := "Error: this server has no OffiCraft warden for linux/arm64.\nThe install code was NOT consumed.\n"
		if run.err == nil || !reflect.DeepEqual(run.curl, wantCurl) || run.warden != "" || run.output != want {
			t.Fatalf("err=%v curl=%q warden=%q output=%q, want a failure with %q after only the probe",
				run.err, run.curl, run.warden, run.output, want)
		}
	})

	t.Run("a namespace changes only how the install line names the station", func(t *testing.T) {
		plain := buildInstallScriptWithCode(base, code, "")
		got := buildInstallScriptWithCode(base, code, "seth")
		wantLine := `OC_NAMESPACE="seth" OC_BASE="` + base + `" OC_TOKEN="$OC_TOKEN" ./ocwarden install --force`
		if !strings.Contains(got, wantLine) {
			t.Fatalf("namespaced install line missing %q:\n%s", wantLine, got)
		}
		if strings.Replace(got, `"seth"`, `""`, 1) != strings.Replace(plain, " --canonical", "", 1) {
			t.Fatalf("namespace must change nothing but how the install line names the station:\n%s", got)
		}
	})
}

func TestHandleClaimMachineTokenApiMachinesClaimPost_Mainline(t *testing.T) {
	onboard := func(t *testing.T, s *apiServer) machineOnboardResultDTO {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/machines",
			strings.NewReader(`{"display_name":"claim-test-box"}`))
		s.HandleOnboardMachineApiMachinesPost(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("onboard: %d %s", rec.Code, rec.Body.String())
		}
		var dto machineOnboardResultDTO
		if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return dto
	}
	claim := func(t *testing.T, s *apiServer, body string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/machines/claim", strings.NewReader(body))
		s.HandleClaimMachineTokenApiMachinesClaimPost(rec, req)
		return rec
	}

	t.Run("redeems a live code once: 200 with a working token, then 401", func(t *testing.T) {
		s := newMachinesTestServer(t)
		ob := onboard(t, s)
		if ob.ClaimCode == "" || ob.ClaimExpiresIn != machineClaimTTLSecs {
			t.Fatalf("onboard must mint a claim code: %+v", ob)
		}
		if !strings.Contains(ob.BootCommand, "/install.sh?code="+ob.ClaimCode) {
			t.Fatalf("onboard boot command must carry the claim code: %q", ob.BootCommand)
		}
		if strings.Contains(ob.BootCommand, ob.Token) {
			t.Fatalf("onboard boot command must never embed the exec-token: %q", ob.BootCommand)
		}

		rec := claim(t, s, `{"code":"`+ob.ClaimCode+`"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("claim: %d %s", rec.Code, rec.Body.String())
		}
		var dto machineClaimResultDTO
		if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if dto.MachineID != ob.MachineID || dto.ExpiresIn != int64(s.wardenCredLifetimeValue()) {
			t.Fatalf("claim result drifted from the onboard mint: %+v", dto)
		}
		assertWardenCredential(t, s, dto.Token, ob.MachineID)

		// Single-use: the same code is spent.
		if rec := claim(t, s, `{"code":"`+ob.ClaimCode+`"}`); rec.Code != http.StatusUnauthorized {
			t.Fatalf("second redemption must 401: %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("unknown, expired, and missing codes are flat denials", func(t *testing.T) {
		s := newMachinesTestServer(t)
		if rec := claim(t, s, `{"code":"never-minted"}`); rec.Code != http.StatusUnauthorized {
			t.Fatalf("unknown code must 401: %d %s", rec.Code, rec.Body.String())
		}
		ob := onboard(t, s)
		s.machineClaims.mu.Lock()
		entry := s.machineClaims.codes[ob.ClaimCode]
		entry.expiresAt = time.Now().Add(-time.Second)
		s.machineClaims.codes[ob.ClaimCode] = entry
		s.machineClaims.mu.Unlock()
		if rec := claim(t, s, `{"code":"`+ob.ClaimCode+`"}`); rec.Code != http.StatusUnauthorized {
			t.Fatalf("expired code must 401: %d %s", rec.Code, rec.Body.String())
		}
		if rec := claim(t, s, `{}`); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("missing code field must 422: %d %s", rec.Code, rec.Body.String())
		}
	})
}

// assertWardenCredential proves the token carries the CONFIGURED lifetime and
// really stops working at the end of it. T-fc53 第二段 reversed this helper: it
// used to be assertPermanentWardenToken and proved the opposite (no exp claim,
// accepted a century later).
//
// 🔴 IT ASSERTS BOTH ENDS, and the second one is the point. Reading exp out of
// the claims proves what was STAMPED; verifying the token one second past it
// proves what the auth layer DOES with that stamp. A mint that wrote an exp
// nothing enforced would satisfy the first check alone, and that is precisely
// the state this package exists to leave — the setting was published to the
// fleet for a whole release while nothing on the server acted on it.
//
// Looking at the response's expires_in is deliberately NOT how this is measured:
// a response field could drift from the credential and the caller would be told
// a lifetime the token does not have.
func assertWardenCredential(t *testing.T, s *apiServer, token, wantMachineID string) {
	t.Helper()
	lifetime := int64(s.wardenCredLifetimeValue())
	claims, err := verifyJWT(token, s.keys.signingSecret(), time.Now().Unix())
	if err != nil {
		t.Fatalf("a freshly minted warden credential must verify: %v", err)
	}
	if claims["sub"] != wantMachineID || claims["scope"] != "agent" {
		t.Fatalf("warden identity drifted: %v", claims)
	}
	exp, ok := claims["exp"].(float64)
	if !ok {
		t.Fatalf("warden credentials carry an exp again (T-fc53 第二段) — got claims %v", claims)
	}
	iat, ok := claims["iat"].(float64)
	if !ok {
		t.Fatalf("warden token must carry iat: %v", claims)
	}
	if got := int64(exp - iat); got != lifetime {
		t.Fatalf("warden credential lifetime = %d s, want the configured %d s — "+
			"the mint and auth.warden_credential_lifetime_secs must be the same "+
			"number, or the fleet renews on a clock the credential does not keep",
			got, lifetime)
	}
	// The enforced half. One second past exp the auth layer must refuse it.
	if _, err := verifyJWT(token, s.keys.signingSecret(), int64(exp)+1); err == nil {
		t.Fatalf("a warden credential one second past its own exp still verified — "+
			"the exp is decoration, not an expiry (claims %v)", claims)
	}
}

// TestWardenCredentialsCarryTheConfiguredLifetimeAcrossAllMachineMintPaths walks
// EVERY production path that mints a machine credential and asserts the same
// shape at each one. It was TestWardenCredentialsNeverExpireAcrossAllMachineMintPaths
// and asserted the opposite until T-fc53 第二段; the name moved with the contract,
// because a test whose name promises "never expire" is a test the next reader
// trusts without opening.
//
// 🔴 THE FAN-OUT IS THE WHOLE VALUE. Five call sites reach mintWardenToken and
// four of them answer expires_in on the wire. A change made at one caller —
// which is how a lifetime argument would have been threaded — leaves the other
// four minting the old shape, and every one of them is a path a real machine is
// installed through.
func TestWardenCredentialsCarryTheConfiguredLifetimeAcrossAllMachineMintPaths(t *testing.T) {
	s := newMachinesTestServer(t)
	want := int64(s.wardenCredLifetimeValue())

	// Onboard accepts the legacy override for compatibility, but ttl_days must
	// still not reach the warden credential: its lifetime is the org setting.
	onboardRec := httptest.NewRecorder()
	onboardReq := httptest.NewRequest("POST", "/api/machines",
		strings.NewReader(`{"display_name":"permanent-box","ttl_days":401}`))
	s.HandleOnboardMachineApiMachinesPost(onboardRec, onboardReq)
	if onboardRec.Code != http.StatusOK {
		t.Fatalf("onboard: %d %s", onboardRec.Code, onboardRec.Body.String())
	}
	var onboard machineOnboardResultDTO
	if err := json.Unmarshal(onboardRec.Body.Bytes(), &onboard); err != nil {
		t.Fatalf("unmarshal onboard: %v", err)
	}
	if onboard.ExpiresIn != want {
		t.Fatalf("onboard expires_in = %d, want the configured lifetime %d", onboard.ExpiresIn, want)
	}
	assertWardenCredential(t, s, onboard.Token, onboard.MachineID)

	bootRec := httptest.NewRecorder()
	bootReq := httptest.NewRequest("GET", "/api/machines/"+onboard.MachineID+"/boot-command", nil)
	s.HandleMachineBootCommandApiMachinesMachineIdBootCommandGet(bootRec, bootReq, onboard.MachineID)
	if bootRec.Code != http.StatusOK {
		t.Fatalf("boot-command: %d %s", bootRec.Code, bootRec.Body.String())
	}
	var boot bootCommandResultDTO
	if err := json.Unmarshal(bootRec.Body.Bytes(), &boot); err != nil {
		t.Fatalf("unmarshal boot-command: %v", err)
	}
	if boot.ExpiresIn != want {
		t.Fatalf("boot-command expires_in = %d, want the configured lifetime %d", boot.ExpiresIn, want)
	}
	assertWardenCredential(t, s, boot.Token, onboard.MachineID)

	claimRec := httptest.NewRecorder()
	claimReq := httptest.NewRequest("POST", "/api/machines/claim",
		strings.NewReader(`{"code":"`+boot.ClaimCode+`"}`))
	s.HandleClaimMachineTokenApiMachinesClaimPost(claimRec, claimReq)
	if claimRec.Code != http.StatusOK {
		t.Fatalf("claim: %d %s", claimRec.Code, claimRec.Body.String())
	}
	var claim machineClaimResultDTO
	if err := json.Unmarshal(claimRec.Body.Bytes(), &claim); err != nil {
		t.Fatalf("unmarshal claim: %v", err)
	}
	if claim.ExpiresIn != want {
		t.Fatalf("claim expires_in = %d, want the configured lifetime %d", claim.ExpiresIn, want)
	}
	assertWardenCredential(t, s, claim.Token, onboard.MachineID)

	// Exercise the HTTP bootstrap-here path, then inspect the exact child env
	// it would hand to ocwarden. This proves the route, not only its shared core.
	runs := withRecordedOcwarden(t, 0)
	s.binCacheDir = t.TempDir()
	s.ocwardenFS = fstest.MapFS{
		"ocwarden":  {Data: []byte("test warden")},
		"officraft": {Data: []byte("test anchor")},
	}
	// bootstrap-here can only ever act for the server-local machine (T-ce3d),
	// so its credential is minted for ServerSelfHost, not for the box just
	// onboarded above.
	putTestMember(t, s, Member{
		ID: ServerSelfHost, Name: "this server", Kind: KindWarden, Effort: "medium",
		DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
	})
	bootstrapRec := httptest.NewRecorder()
	bootstrapReq := httptest.NewRequest("POST", "/api/machines/"+ServerSelfHost+"/bootstrap-here", nil)
	s.HandleBootstrapHereApiMachinesMachineIdBootstrapHerePost(bootstrapRec, bootstrapReq, ServerSelfHost)
	if bootstrapRec.Code != http.StatusOK {
		t.Fatalf("bootstrap-here: %d %s", bootstrapRec.Code, bootstrapRec.Body.String())
	}
	if len(*runs) != 1 {
		t.Fatalf("bootstrap-here must invoke ocwarden once, got %d", len(*runs))
	}
	token, ok := envValue((*runs)[0].env, "OC_TOKEN")
	if !ok {
		t.Fatal("bootstrap-here must pass its warden token to ocwarden")
	}
	assertWardenCredential(t, s, token, ServerSelfHost)
}

func TestNonWardenTokensStillExpireAndKeepThe400DayClamp(t *testing.T) {
	s := newMachinesTestServer(t)
	agent := Member{ID: "m-expiring-agent", Name: "agent", Kind: KindStaff,
		Effort: "medium", RosterStatus: RosterStatusActive}
	putTestMember(t, s, agent)
	if _, err := s.mintWardenToken(agent); err == nil {
		t.Fatal("the warden mint must refuse a non-warden member — a machine " +
			"credential is exempt from the agent iat floor, so an agent holding " +
			"one has a credential no boot report can end")
	}

	// POST /api/mint is the public long-lived non-warden mint seam. A 401-day
	// request proves the existing 400-day ceiling remains live rather than being
	// removed to make warden credentials permanent.
	mintRec := httptest.NewRecorder()
	mintReq := httptest.NewRequest("POST", "/api/mint",
		strings.NewReader(`{"member_id":"m-expiring-agent","ttl_days":401}`))
	s.HandleMintApiMintPost(mintRec, mintReq)
	if mintRec.Code != http.StatusOK {
		t.Fatalf("mint: %d %s", mintRec.Code, mintRec.Body.String())
	}
	var minted tokenDTO
	if err := json.Unmarshal(mintRec.Body.Bytes(), &minted); err != nil {
		t.Fatalf("unmarshal mint: %v", err)
	}
	if minted.ExpiresIn != maxAgentTTLSecs {
		t.Fatalf("non-warden mint expires_in = %d, want 400-day cap %d", minted.ExpiresIn, maxAgentTTLSecs)
	}
	claims, err := verifyJWT(minted.Token, s.keys.signingSecret(), time.Now().Unix())
	if err != nil {
		t.Fatalf("capped agent token must verify before expiry: %v", err)
	}
	if _, hasExpiry := claims["exp"]; !hasExpiry {
		t.Fatalf("agent token must retain exp: %v", claims)
	}
	if _, err := verifyJWT(minted.Token, s.keys.signingSecret(), time.Now().Add(401*24*time.Hour).Unix()); !errors.Is(err, errExpiredToken) {
		t.Fatalf("capped agent token must expire after the cap, got %v", err)
	}

	worker := Member{ID: "ow-expiring-worker", Name: "worker", Kind: KindOutsource,
		Effort: "medium", RosterStatus: RosterStatusActive}
	workerToken, err := s.mintMemberToken(worker, 60)
	if err != nil {
		t.Fatalf("mint worker token: %v", err)
	}
	if _, err := verifyJWT(workerToken, s.keys.signingSecret(), time.Now().Add(61*time.Second).Unix()); !errors.Is(err, errExpiredToken) {
		t.Fatalf("worker token must remain expiring, got %v", err)
	}
}

func TestMachineBinStatus_Mainline(t *testing.T) {
	newServerWithHashes := func(t *testing.T) *apiServer {
		s := newMachinesTestServer(t)
		// Pin the embed hashes: the go:embed bindist content depends on what a
		// CI stage left behind, so the verdict logic is tested against fixed
		// fixtures, never the checkout state.
		s.binHashes = map[string]map[string]string{
			serverBinPlatform.wire(): {"ocwarden": "aaa111", "ocagent": "bbb222"},
		}
		return s
	}
	report := func(s *apiServer, id string, bins map[string]any) {
		s.telemetry.Set(id, map[string]any{"binaries": bins})
	}
	verdict := func(v *string) string {
		if v == nil {
			return "<nil>"
		}
		return *v
	}

	t.Run("no heartbeat fingerprints yet reads unknown", func(t *testing.T) {
		s := newServerWithHashes(t)
		if got := s.machineBinStatus("m-box"); got != nil {
			t.Fatalf("verdict = %s, want nil (no telemetry entry)", verdict(got))
		}
		report(s, "m-box", nil) // entry exists, binaries absent (old warden build)
		if got := s.machineBinStatus("m-box"); got != nil {
			t.Fatalf("verdict = %s, want nil (no fingerprints reported)", verdict(got))
		}
	})

	t.Run("all fingerprints matching reads current", func(t *testing.T) {
		s := newServerWithHashes(t)
		report(s, "m-box", map[string]any{"ocwarden": "aaa111", "ocagent": "bbb222"})
		if got := s.machineBinStatus("m-box"); got == nil || *got != binStatusCurrent {
			t.Fatalf("verdict = %s, want current", verdict(got))
		}
	})

	t.Run("any mismatching fingerprint reads stale", func(t *testing.T) {
		s := newServerWithHashes(t)
		report(s, "m-box", map[string]any{"ocwarden": "aaa111", "ocagent": "OLD999"})
		if got := s.machineBinStatus("m-box"); got == nil || *got != binStatusStale {
			t.Fatalf("verdict = %s, want stale", verdict(got))
		}
	})

	t.Run("a partial match with no mismatch reads unknown, never current", func(t *testing.T) {
		s := newServerWithHashes(t)
		report(s, "m-box", map[string]any{"ocwarden": "aaa111"})
		if got := s.machineBinStatus("m-box"); got != nil {
			t.Fatalf("verdict = %s, want nil (ocagent unproven)", verdict(got))
		}
	})

	t.Run("no embedded bindist to compare against reads unknown", func(t *testing.T) {
		s := newMachinesTestServer(t)
		s.binHashes = map[string]map[string]string{}
		report(s, "m-box", map[string]any{"ocwarden": "aaa111", "ocagent": "bbb222"})
		if got := s.machineBinStatus("m-box"); got != nil {
			t.Fatalf("verdict = %s, want nil (nothing embedded)", verdict(got))
		}
	})

	t.Run("the machine list row carries the verdict", func(t *testing.T) {
		s := newServerWithHashes(t)
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
		report(s, "m-box", map[string]any{"ocwarden": "aaa111", "ocagent": "OLD999"})
		rec := httptest.NewRecorder()
		s.HandleListMachinesApiMachinesGet(rec, httptest.NewRequest("GET", "/api/machines", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("list machines: %d %s", rec.Code, rec.Body.String())
		}
		var rows []map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
			t.Fatalf("decode: %v", err)
		}
		byID := map[string]map[string]any{}
		for _, row := range rows {
			byID[row["machine_id"].(string)] = row
		}
		if got := byID["m-box"]["bin_status"]; got != binStatusStale {
			t.Fatalf("m-box bin_status = %v, want stale", got)
		}
		// The seeded server-self warden has no telemetry → honest null.
		if got := byID[ServerSelfHost]["bin_status"]; got != nil {
			t.Fatalf("server-self bin_status = %v, want null", got)
		}
	})
}

// TestMachineWardenShape is the read-back twin of TestMachineBinStatus above,
// and the contrast with it is the contract: bin_status is COMPUTED here from two
// sources (what the machine reported vs what this server embeds), while
// warden_shape is REPORTED — only the warden's own process can read its parent,
// so the server has nothing to derive it from and must pass it through.
//
// The case that matters most is the last one: absent must stay absent. A missing
// field means "this warden build predates the anchor-cutover release"; the
// reported "unknown" means "the new build ran and could not tell". Collapsing
// either into the other would make the migration's own progress unreadable.
func TestMachineWardenShape_Mainline(t *testing.T) {
	report := func(s *apiServer, id string, entry map[string]any) {
		s.telemetry.Set(id, entry)
	}
	shape := func(v *string) string {
		if v == nil {
			return "<nil>"
		}
		return *v
	}

	t.Run("a machine that has never reported one reads nil", func(t *testing.T) {
		s := newMachinesTestServer(t)
		if got := s.machineWardenShape("m-box"); got != nil {
			t.Fatalf("shape = %s, want nil (no telemetry entry)", shape(got))
		}
		// An entry with other fields but no shape is the old-warden case, and it
		// must NOT read as "unknown".
		report(s, "m-box", map[string]any{"binaries": map[string]any{"ocwarden": "aaa111"}})
		if got := s.machineWardenShape("m-box"); got != nil {
			t.Fatalf("shape = %s, want nil (reported no shape)", shape(got))
		}
	})

	for _, want := range []string{"anchor", "legacy", "unknown"} {
		t.Run("a reported "+want+" passes through verbatim", func(t *testing.T) {
			s := newMachinesTestServer(t)
			report(s, "m-box", map[string]any{"warden_shape": want})
			if got := s.machineWardenShape("m-box"); got == nil || *got != want {
				t.Fatalf("shape = %s, want %q", shape(got), want)
			}
		})
	}

	t.Run("the machine list row carries the reported shape", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
		report(s, "m-box", map[string]any{"warden_shape": "legacy"})
		rec := httptest.NewRecorder()
		s.HandleListMachinesApiMachinesGet(rec, httptest.NewRequest("GET", "/api/machines", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("list machines: %d %s", rec.Code, rec.Body.String())
		}
		var rows []map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
			t.Fatalf("decode: %v", err)
		}
		byID := map[string]map[string]any{}
		for _, row := range rows {
			byID[row["machine_id"].(string)] = row
		}
		if got := byID["m-box"]["warden_shape"]; got != "legacy" {
			t.Fatalf("m-box warden_shape = %v, want legacy", got)
		}
		// The seeded server-self warden has never reported → the key is on the
		// wire and null, NOT "unknown".
		row, listed := byID[ServerSelfHost]
		if !listed {
			t.Fatalf("server-self row missing from %v", byID)
		}
		if got, present := row["warden_shape"]; !present || got != nil {
			t.Fatalf("server-self warden_shape = %v (present=%v), want an explicit null",
				got, present)
		}
	})
}

// TestMachineCutoverEffect is the registry-row read-back for the verdict that
// says whether the cutover actually reached the agent-carrying processes.
//
// Same passthrough contract as the shape above, and the same absent-vs-reported
// distinction — but the words are NOT the same three, and the pair is allowed to
// DISAGREE. "anchor" plus "not_effective" is not a contradiction for the server
// to reconcile: it is the state the incident had, and the reason this second
// field exists at all. A server that derived either from the other would erase
// exactly the case worth seeing.
func TestMachineCutoverEffect_Mainline(t *testing.T) {
	effect := func(v *string) string {
		if v == nil {
			return "<nil>"
		}
		return *v
	}

	t.Run("a machine that has never reported one reads nil", func(t *testing.T) {
		s := newMachinesTestServer(t)
		if got := s.machineCutoverEffect("m-box"); got != nil {
			t.Fatalf("effect = %s, want nil (no telemetry entry)", effect(got))
		}
		// A heartbeat that carries a SHAPE but no effect is the warden build in
		// between the two releases. It must not borrow the shape's answer, and it
		// must not read as the reported "unproven".
		s.telemetry.Set("m-box", map[string]any{"warden_shape": "anchor"})
		if got := s.machineCutoverEffect("m-box"); got != nil {
			t.Fatalf("effect = %s, want nil (reported a shape, no effect)", effect(got))
		}
		// An empty string is not a verdict either. The ingest handler refuses it,
		// but the read-back is also reached from entries written before that
		// handler existed and from any future writer, and an empty string on the
		// wire would narrow to null on the client anyway — so the honest thing is
		// to not put it there.
		s.telemetry.Set("m-box", map[string]any{"cutover_effect": ""})
		if got := s.machineCutoverEffect("m-box"); got != nil {
			t.Fatalf("effect = %q, want nil (an empty string is not a verdict)", effect(got))
		}
		// Nor is a value of the wrong type.
		s.telemetry.Set("m-box", map[string]any{"cutover_effect": 5})
		if got := s.machineCutoverEffect("m-box"); got != nil {
			t.Fatalf("effect = %s, want nil (a non-string is not a verdict)", effect(got))
		}
	})

	for _, want := range []string{"effective", "not_effective", "unproven"} {
		t.Run("a reported "+want+" passes through verbatim", func(t *testing.T) {
			s := newMachinesTestServer(t)
			s.telemetry.Set("m-box", map[string]any{"cutover_effect": want})
			if got := s.machineCutoverEffect("m-box"); got == nil || *got != want {
				t.Fatalf("effect = %s, want %q", effect(got), want)
			}
		})
	}

	t.Run("the machine list row carries shape and effect independently", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
		s.telemetry.Set("m-box", map[string]any{
			"warden_shape": "anchor", "cutover_effect": "not_effective",
		})
		rec := httptest.NewRecorder()
		s.HandleListMachinesApiMachinesGet(rec, httptest.NewRequest("GET", "/api/machines", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("list machines: %d %s", rec.Code, rec.Body.String())
		}
		var rows []map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
			t.Fatalf("decode: %v", err)
		}
		byID := map[string]map[string]any{}
		for _, row := range rows {
			byID[row["machine_id"].(string)] = row
		}
		if got := byID["m-box"]["warden_shape"]; got != "anchor" {
			t.Fatalf("m-box warden_shape = %v, want anchor", got)
		}
		if got := byID["m-box"]["cutover_effect"]; got != "not_effective" {
			t.Fatalf("m-box cutover_effect = %v, want not_effective — the row must "+
				"carry the disagreement, not resolve it", got)
		}
		// The seeded server-self warden has never reported → the key is on the
		// wire and null, NOT "unproven".
		row, listed := byID[ServerSelfHost]
		if !listed {
			t.Fatalf("server-self row missing from %v", byID)
		}
		if got, present := row["cutover_effect"]; !present || got != nil {
			t.Fatalf("server-self cutover_effect = %v (present=%v), want an explicit null",
				got, present)
		}
	})
}

func TestMachineClaudeInfo_Mainline(t *testing.T) {
	report := func(s *apiServer, id string, probe map[string]any) {
		s.telemetry.Set(id, map[string]any{"claude": probe})
	}
	str := func(v *string) string {
		if v == nil {
			return "<nil>"
		}
		return *v
	}

	t.Run("no telemetry entry reads all-nil", func(t *testing.T) {
		s := newMachinesTestServer(t)
		version, credSource, subReadable := s.machineClaudeInfo("m-box")
		if version != nil || credSource != nil || subReadable != nil {
			t.Fatalf("got %s/%s/%v, want all nil (no entry)", str(version), str(credSource), subReadable)
		}
	})

	t.Run("entry without a claude probe reads all-nil (old warden)", func(t *testing.T) {
		s := newMachinesTestServer(t)
		s.telemetry.Set("m-box", map[string]any{"hardware": map[string]any{"cpu_pct": 1.0}})
		version, credSource, subReadable := s.machineClaudeInfo("m-box")
		if version != nil || credSource != nil || subReadable != nil {
			t.Fatalf("got %s/%s/%v, want all nil (no probe)", str(version), str(credSource), subReadable)
		}
	})

	t.Run("cred_source synthesizes the four-value matrix", func(t *testing.T) {
		s := newMachinesTestServer(t)
		for _, tc := range []struct {
			credFile, keychain bool
			want               string
		}{
			{true, true, claudeCredSourceBoth},
			{true, false, claudeCredSourceFile},
			{false, true, claudeCredSourceKeychain},
			{false, false, claudeCredSourceNone},
		} {
			report(s, "m-box", map[string]any{"cred_file": tc.credFile, "keychain": tc.keychain})
			_, credSource, _ := s.machineClaudeInfo("m-box")
			if credSource == nil || *credSource != tc.want {
				t.Errorf("cred_file=%v keychain=%v: cred_source = %s, want %s",
					tc.credFile, tc.keychain, str(credSource), tc.want)
			}
		}
	})

	t.Run("partial probe synthesizes what it can", func(t *testing.T) {
		s := newMachinesTestServer(t)
		// keychain unreported (non-darwin) + cred_file true → a true still
		// identifies its source.
		report(s, "m-box", map[string]any{"version": "2.1.211", "cred_file": true})
		version, credSource, subReadable := s.machineClaudeInfo("m-box")
		if version == nil || *version != "2.1.211" {
			t.Fatalf("version = %s, want 2.1.211", str(version))
		}
		if credSource == nil || *credSource != claudeCredSourceFile {
			t.Fatalf("cred_source = %s, want file", str(credSource))
		}
		if subReadable != nil {
			t.Fatalf("sub_readable = %v, want nil (unreported)", *subReadable)
		}
		// A lone false proves nothing (the other source is unknown) → nil.
		report(s, "m-box", map[string]any{"cred_file": false})
		if _, credSource, _ := s.machineClaudeInfo("m-box"); credSource != nil {
			t.Fatalf("lone-false cred_source = %s, want nil", str(credSource))
		}
		// Both bools missing → nil; empty version string → nil.
		report(s, "m-box", map[string]any{"version": "", "sub_readable": false})
		version, credSource, subReadable = s.machineClaudeInfo("m-box")
		if version != nil || credSource != nil {
			t.Fatalf("got version=%s cred_source=%s, want nil/nil", str(version), str(credSource))
		}
		if subReadable == nil || *subReadable != false {
			t.Fatalf("sub_readable = %v, want false", subReadable)
		}
	})

	t.Run("the machine list row carries the claude columns", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
		report(s, "m-box", map[string]any{
			"version": "2.1.211", "cred_file": false, "sub_readable": false, "keychain": true})
		rec := httptest.NewRecorder()
		s.HandleListMachinesApiMachinesGet(rec, httptest.NewRequest("GET", "/api/machines", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("list machines: %d %s", rec.Code, rec.Body.String())
		}
		var rows []map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
			t.Fatalf("decode: %v", err)
		}
		byID := map[string]map[string]any{}
		for _, row := range rows {
			byID[row["machine_id"].(string)] = row
		}
		box := byID["m-box"]
		if box["claude_version"] != "2.1.211" || box["claude_cred_source"] != claudeCredSourceKeychain ||
			box["claude_sub_readable"] != false {
			t.Fatalf("m-box claude columns = %v/%v/%v, want 2.1.211/keychain/false",
				box["claude_version"], box["claude_cred_source"], box["claude_sub_readable"])
		}
		// The seeded server-self warden has no telemetry → honest nulls.
		self := byID[ServerSelfHost]
		if self["claude_version"] != nil || self["claude_cred_source"] != nil ||
			self["claude_sub_readable"] != nil {
			t.Fatalf("server-self claude columns = %v/%v/%v, want nulls",
				self["claude_version"], self["claude_cred_source"], self["claude_sub_readable"])
		}
	})
}

func TestHandleUpgradeMachine(t *testing.T) {
	putBox := func(t *testing.T, s *apiServer) {
		t.Helper()
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
	}
	upgrade := func(t *testing.T, s *apiServer, id string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/machines/"+id+"/upgrade", nil)
		s.HandleUpgradeMachineApiMachinesMemberIdUpgradePost(rec, req, id)
		return rec
	}
	decode := func(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode: %v (%s)", err, rec.Body.String())
		}
		return out
	}

	t.Run("online warden gets exactly one update frame", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putBox(t, s)
		l, err := s.hub.Connect("m-box", "m-box") // the warden's own live SSE
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		defer s.hub.Disconnect(l)

		rec := upgrade(t, s, "m-box")
		if rec.Code != http.StatusOK {
			t.Fatalf("upgrade: %d %s", rec.Code, rec.Body.String())
		}
		out := decode(t, rec)
		if out["dispatched"] != true || out["member_id"] != "m-box" || out["machine_id"] != "m-box" {
			t.Fatalf("result = %v, want dispatched m-box", out)
		}
		frames := s.hub.DrainWardenCommands("m-box")
		if len(frames) != 1 {
			t.Fatalf("warden FIFO = %d frames, want 1", len(frames))
		}
		text := string(frames[0].Frame)
		if !strings.HasPrefix(text, "data: ") {
			t.Fatalf("frame is not a bare data: event: %q", text)
		}
		var envelope struct {
			Topic string `json:"topic"`
			Data  struct {
				RPC  string         `json:"rpc"`
				Args map[string]any `json:"args"`
			} `json:"data"`
		}
		payload := strings.TrimSuffix(strings.TrimPrefix(text, "data: "), "\n\n")
		if err := json.Unmarshal([]byte(payload), &envelope); err != nil {
			t.Fatalf("decode frame: %v (%q)", err, payload)
		}
		if envelope.Topic != wardenCommandTopic || envelope.Data.RPC != reconcileCmdUpdate ||
			envelope.Data.Args["member_id"] != "m-box" {
			t.Fatalf("frame = %+v, want warden-command update for m-box", envelope)
		}
		// Fire-and-forget: no desired-state intent was written.
		if got := desiredStateOf(t, s, "m-box"); got != DesiredStateOffline {
			t.Fatalf("desired_state = %q, want untouched offline", got)
		}
	})

	t.Run("offline warden dispatches nothing", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putBox(t, s)
		rec := upgrade(t, s, "m-box")
		if rec.Code != http.StatusOK {
			t.Fatalf("upgrade: %d %s", rec.Code, rec.Body.String())
		}
		if out := decode(t, rec); out["dispatched"] != false {
			t.Fatalf("result = %v, want dispatched=false", out)
		}
		if frames := s.hub.DrainWardenCommands("m-box"); len(frames) != 0 {
			t.Fatalf("offline warden FIFO = %d frames, want 0", len(frames))
		}
	})

	t.Run("unknown or non-warden member is 404", func(t *testing.T) {
		s := newMachinesTestServer(t)
		if rec := upgrade(t, s, "m-ghost"); rec.Code != http.StatusNotFound {
			t.Fatalf("unknown machine: %d, want 404", rec.Code)
		}
		putTestMember(t, s, testAgent("m-a"))
		if rec := upgrade(t, s, "m-a"); rec.Code != http.StatusNotFound {
			t.Fatalf("non-warden member: %d, want 404", rec.Code)
		}
	})
}

func TestHandleDeleteMachine(t *testing.T) {
	putBox := func(t *testing.T, s *apiServer) {
		t.Helper()
		putTestMember(t, s, Member{
			ID: "m-box", Name: "box", Kind: KindWarden, Effort: "medium",
			DesiredState: DesiredStateOffline, RosterStatus: RosterStatusActive,
		})
	}
	deleteBox := func(t *testing.T, s *apiServer) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("DELETE", "/api/machines/m-box", nil)
		s.HandleDeleteMachineApiMachinesMemberIdDelete(rec, req, "m-box")
		return rec
	}

	t.Run("blocks while an agent is ACTUALLY online on the machine", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putBox(t, s)
		putTestMember(t, s, testAgent("m-a"))
		l, err := s.hub.Connect("m-a", "m-box") // live SSE machine claim
		if err != nil {
			t.Fatalf("connect: %v", err)
		}

		if rec := deleteBox(t, s); rec.Code != http.StatusConflict {
			t.Fatalf("online agent on the machine must 409: %d %s", rec.Code, rec.Body.String())
		}
		s.hub.Disconnect(l)
		if rec := deleteBox(t, s); rec.Code != http.StatusOK {
			t.Fatalf("all agents offline must delete directly: %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("an offline agent merely BOUND to the machine never blocks", func(t *testing.T) {
		s := newMachinesTestServer(t)
		putBox(t, s)
		bound := testAgent("m-a")
		bound.DesiredMachineID = "m-box" // desired binding, no live session
		putTestMember(t, s, bound)

		if rec := deleteBox(t, s); rec.Code != http.StatusOK {
			t.Fatalf("desired-bound offline agent must not block: %d %s", rec.Code, rec.Body.String())
		}
		m, _ := s.dal.GetMember("m-box")
		if m.RosterStatus != RosterStatusRemoved {
			t.Fatalf("delete must soft-remove the record: %+v", m)
		}
	})
}

// ---------------------------------------------------------------------------
// teardown-here — the CANONICAL/NAMESPACED argv+env contract (T-2257)
//
// MOVED, NOT DELETED (T-42a0). This block used to drive the contract through
// `POST /api/machines/m-box/teardown-here` and asserted, in so many words, that
// the argv carries NO machine id and that m-box ends up soft-deleted. Both
// halves were true of the code and both were the DEFECT: the argv carries no
// machine id because the child is addressed by HOME/uid/namespace, i.e. it
// always tears down THIS host — so "m-box gets removed" was the roster being
// falsified about a daemon that was never touched. The endpoint now refuses a
// foreign target, and the argv/env contract lives with the function that
// actually owns it (runWardenTeardownHere), driven directly:
//
//	api_machines_teardown_target_t42a0_test.go
//	  TestTeardownHere_CoreStillSpellsItsOwnTarget  (T-2257 argv/env, both arms)
//	  TestTeardownHere_NamingAnotherMachineIsRefused (the new contract)
//
// CONFIRM-THEN-REMOVE is no longer reachable through this route and is
// therefore no longer asserted through it — pinning it via the handler would
// mean pinning a promise the endpoint no longer makes.
// ---------------------------------------------------------------------------

func envValue(env []string, key string) (string, bool) {
	for i := len(env) - 1; i >= 0; i-- {
		if strings.HasPrefix(env[i], key+"=") {
			return strings.TrimPrefix(env[i], key+"="), true
		}
	}
	return "", false
}

type installScriptRun struct {
	curl   []string
	warden string
	output string
	err    error
}

// runInstallScriptWithStubs executes a rendered install script under bash with
// uname, curl, tmux and sed answered by stubs, so what it would fetch on a given
// machine is observed without a network or a real install.
// overrides replaces stub bodies by name; an empty body removes that stub.
func runInstallScriptWithStubs(t *testing.T, script, kernel, machine, probeStatus string, overrides ...map[string]string) installScriptRun {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	work := filepath.Join(dir, "work")
	for _, d := range []string{bin, work} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	curlLog := filepath.Join(dir, "curl.log")
	wardenLog := filepath.Join(dir, "warden.log")
	stubs := map[string]string{
		"uname": `#!/bin/sh
case "$1" in -s) echo "` + kernel + `" ;; -m) echo "` + machine + `" ;; esac
`,
		"tmux": "#!/bin/sh\n",
		"curl": `#!/bin/sh
printf '%s\n' "$*" >>"` + curlLog + `"
for arg in "$@"; do
  case "$arg" in
    -sI) printf '%s' "` + probeStatus + `"; exit 0 ;;
    */api/machines/claim) printf '{"token":"tok"}'; exit 0 ;;
    ocwarden) printf '#!/bin/sh\nprintf "%%s" "$*" >"` + wardenLog + `"\n' >ocwarden; exit 0 ;;
  esac
done
`,
	}
	path := bin + ":/usr/bin:/bin"
	for _, o := range overrides {
		for name, body := range o {
			if body == "" {
				// A removed stub must not resolve from the host either: CI runners ship tmux in /usr/bin.
				delete(stubs, name)
				path = bin
			} else {
				stubs[name] = strings.ReplaceAll(body, "$BIN", bin)
			}
		}
	}
	for name, body := range stubs {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, tool := range []string{"sed", "sh", "id", "chmod", "basename"} {
		toolPath, err := exec.LookPath(tool)
		if err != nil {
			t.Fatalf("%s: %v", tool, err)
		}
		if err := os.Symlink(toolPath, filepath.Join(bin, tool)); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("bash", "-c", script)
	cmd.Dir = work
	cmd.Env = []string{"PATH=" + path, "HOME=" + dir}
	out, runErr := cmd.CombinedOutput()
	run := installScriptRun{output: string(out), err: runErr}
	if raw, err := os.ReadFile(curlLog); err == nil {
		run.curl = strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	}
	if raw, err := os.ReadFile(wardenLog); err == nil {
		run.warden = string(raw)
	}
	return run
}
