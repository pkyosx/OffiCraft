package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"testing/synctest"
	"time"
)

// jwtWardenOne is a three-part token whose payload decodes to {"sub":"warden-1"}.
const jwtWardenOne = "header.eyJzdWIiOiJ3YXJkZW4tMSJ9.signature"

const jwtNoSub = "header.eyJub3N1YiI6MX0.sig"

// roundTripFunc is the http seam: it answers a request without a listening server.
type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestLoadConfig(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want Config
	}{
		{"a loopback base keeps its scheme and loses its trailing slash", map[string]string{
			"OC_BASE": "http://127.0.0.1:7755/", "OC_TOKEN": jwtWardenOne,
		}, Config{Base: "http://127.0.0.1:7755", Token: jwtWardenOne, ID: "warden-1"}},
		{"an explicit OC_ID wins over the token subject", map[string]string{
			"OC_BASE": "http://127.0.0.1:7755", "OC_TOKEN": jwtWardenOne, "OC_ID": "machine-7",
		}, Config{Base: "http://127.0.0.1:7755", Token: jwtWardenOne, ID: "machine-7"}},
		{"a remote base is re-schemed and stripped to its authority", map[string]string{
			"OC_BASE": "http://oc.example.com/api/?x=1", "OC_TOKEN": jwtWardenOne,
		}, Config{Base: "https://oc.example.com", Token: jwtWardenOne, ID: "warden-1"}},
		{"an unset OC_BASE is left empty, never guessed", map[string]string{}, Config{}},
		{"a token with no sub leaves the id empty", map[string]string{
			"OC_TOKEN": jwtNoSub,
		}, Config{Token: jwtNoSub}},
	}
	for _, c := range cases {
		got := loadConfig(func(k string) string { return c.env[k] })
		if got != c.want {
			t.Errorf("%s: config = %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestReadTokfile(t *testing.T) {
	reads := []string{}
	readFile := func(path string) ([]byte, error) {
		reads = append(reads, path)
		switch path {
		case "/Users/eva/.officraft/warden/exec-warden.tok":
			return []byte("  jwt-from-file\n"), nil
		case "/custom/warden.tok":
			return []byte("jwt-custom"), nil
		}
		return nil, os.ErrNotExist
	}

	got := readTokfile(func(k string) string { return map[string]string{"HOME": "/Users/eva"}[k] }, readFile)
	if got != "jwt-from-file" {
		t.Errorf("token = %q, want %q (whitespace trimmed)", got, "jwt-from-file")
	}
	if want := []string{"/Users/eva/.officraft/warden/exec-warden.tok"}; !reflect.DeepEqual(reads, want) {
		t.Errorf("reads = %v, want %v", reads, want)
	}

	env := map[string]string{"HOME": "/Users/eva", "OC_WARDEN_TOKFILE": "/custom/warden.tok"}
	if got := readTokfile(func(k string) string { return env[k] }, readFile); got != "jwt-custom" {
		t.Errorf("token = %q, want %q", got, "jwt-custom")
	}

	if got := readTokfile(func(k string) string { return map[string]string{"HOME": "/nobody"}[k] }, readFile); got != "" {
		t.Errorf("a missing token file = %q, want \"\"", got)
	}
	if got := readTokfile(func(string) string { return "" }, readFile); got != "" {
		t.Errorf("no derivable path = %q, want \"\"", got)
	}
}

func TestTokfilePath(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{"the launcher default", map[string]string{"HOME": "/Users/eva"},
			"/Users/eva/.officraft/warden/exec-warden.tok"},
		{"OC_WARDEN_TOKFILE wins", map[string]string{
			"HOME": "/Users/eva", "OC_WARDEN_TOKFILE": "/custom/warden.tok", "OC_NAMESPACE": "lab",
		}, "/custom/warden.tok"},
		{"a namespaced instance has its own file", map[string]string{
			"HOME": "/Users/eva", "OC_NAMESPACE": "lab",
		}, "/Users/eva/.officraft-lab/warden/exec-warden.tok"},
		{"no HOME derives nothing", map[string]string{}, ""},
		{"a malformed namespace derives nothing", map[string]string{
			"HOME": "/Users/eva", "OC_NAMESPACE": "LAB",
		}, ""},
	}
	for _, c := range cases {
		if got := tokfilePath(func(k string) string { return c.env[k] }); got != c.want {
			t.Errorf("%s: tokfilePath = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestTokfileEnv(t *testing.T) {
	base := map[string]string{"HOME": "/Users/eva", "OC_BASE": "http://127.0.0.1:7755", "OC_CLAUDE_BIN": "/bin/claude"}
	readFile := func(path string) ([]byte, error) {
		if path == "/Users/eva/.officraft/warden/exec-warden.tok" {
			return []byte("jwt-from-file\n"), nil
		}
		return nil, os.ErrNotExist
	}

	folded := tokfileEnv(func(k string) string { return base[k] }, readFile)
	if got := folded("OC_TOKEN"); got != "jwt-from-file" {
		t.Errorf("OC_TOKEN = %q, want the token file's contents", got)
	}
	for _, k := range []string{"HOME", "OC_BASE", "OC_CLAUDE_BIN", "OC_ABSENT"} {
		if got, want := folded(k), base[k]; got != want {
			t.Errorf("%s = %q, want %q (passed straight through)", k, got, want)
		}
	}

	explicit := map[string]string{"HOME": "/Users/eva", "OC_TOKEN": "jwt-explicit"}
	folded = tokfileEnv(func(k string) string { return explicit[k] }, readFile)
	if got := folded("OC_TOKEN"); got != "jwt-explicit" {
		t.Errorf("OC_TOKEN = %q, want the explicitly-set token", got)
	}

	empty := tokfileEnv(func(string) string { return "" }, readFile)
	if got := empty("OC_TOKEN"); got != "" {
		t.Errorf("OC_TOKEN = %q, want \"\" when no file can be derived", got)
	}
}

func TestJwtSub(t *testing.T) {
	cases := []struct{ token, want string }{
		{jwtWardenOne, "warden-1"},
		{jwtNoSub, ""},
		{"", ""},
		{"onlyone", ""},
		{"a.b", ""},
		{"a.b.c.d", ""},
		{"header.!!notbase64!!.sig", ""},
		{"header.aGVsbG8.sig", ""},
	}
	for _, c := range cases {
		if got := jwtSub(c.token); got != c.want {
			t.Errorf("jwtSub(%q) = %q, want %q", c.token, got, c.want)
		}
	}
}

func TestParseBattery(t *testing.T) {
	cases := []struct {
		name  string
		text  string
		pct   int
		pctOK bool
		ac    bool
		acOK  bool
	}{
		{"charged on AC", "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t87%; charged; 0:00 remaining present: true",
			87, true, true, true},
		{"discharging", "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t42%; discharging; 3:11 remaining present: true",
			42, true, false, true},
		{"AC attached wording", "AC attached; 100%", 100, true, true, true},
		{"desktop with no battery", "Now drawing from 'AC Power'", 0, false, true, true},
		{"unreadable output", "", 0, false, false, false},
		{"an out-of-range percentage is dropped", "Now drawing from 'AC Power'\n 999%", 0, false, true, true},
	}
	for _, c := range cases {
		pct, pctOK, ac, acOK := parseBattery(c.text)
		if pct != c.pct || pctOK != c.pctOK || ac != c.ac || acOK != c.acOK {
			t.Errorf("%s: got (%d,%v,%v,%v), want (%d,%v,%v,%v)",
				c.name, pct, pctOK, ac, acOK, c.pct, c.pctOK, c.ac, c.acOK)
		}
	}
}

func TestParseCPUPct(t *testing.T) {
	cases := []struct {
		name string
		text string
		want float64
		ok   bool
	}{
		{"a real top line", "CPU usage: 12.50% user, 7.50% sys, 80.00% idle\nPhysMem: 12G used", 20, true},
		{"fully idle", "CPU usage: 0.00% user, 0.00% sys, 100.00% idle", 0, true},
		{"fully busy", "CPU usage: 60.00% user, 40.00% sys, 0.00% idle", 100, true},
		{"rounded to one decimal", "CPU usage: 1.00% user, 0.00% sys, 87.34% idle", 12.7, true},
		{"an over-100 idle is clamped", "CPU usage: 0% user, 0% sys, 140.00% idle", 0, true},
		{"no idle figure", "PhysMem: 12G used (2G wired), 4G unused.", 0, false},
		{"empty", "", 0, false},
	}
	for _, c := range cases {
		got, ok := parseCPUPct(c.text)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: got (%v, %v), want (%v, %v)", c.name, got, ok, c.want, c.ok)
		}
	}
}

func TestParseVMStat(t *testing.T) {
	size, counts, ok := parseVMStat(realVMStat)
	if !ok || size != 16384 {
		t.Fatalf("got (page size %v, ok %v), want (16384, true)", size, ok)
	}
	want := map[string]float64{
		"Pages free": 230372, "Pages active": 1482390, "Pages inactive": 1467600,
		"Pages speculative": 17506, "Pages throttled": 0, "Pages wired down": 283654,
		"Pages purgeable": 37518, "Translation faults": 4174779662,
		"File-backed pages": 1197391, "Anonymous pages": 1770105,
		"Pages stored in compressor": 1415705, "Pages occupied by compressor": 652133,
		"Swapins": 0, "Swapouts": 0,
	}
	if !reflect.DeepEqual(counts, want) {
		t.Errorf("counts = %v, want %v", counts, want)
	}

	if _, _, ok := parseVMStat("Pages free: 230372.\n"); ok {
		t.Error("a dump with no page size must be unusable")
	}
	if _, _, ok := parseVMStat("Mach Virtual Memory Statistics: (page size of 0 bytes)\n"); ok {
		t.Error("a zero page size must be unusable")
	}

	_, counts, ok = parseVMStat("Mach Virtual Memory Statistics: (page size of 4096 bytes)\n" +
		"Pages free:\n230372.\nPages wired down: 283654.\n")
	if !ok {
		t.Fatal("ok = false, want true")
	}
	if got := map[string]float64{"Pages wired down": 283654}; !reflect.DeepEqual(counts, got) {
		t.Errorf("counts = %v, want %v (a label never adopts the next line's number)", counts, got)
	}
}

func TestParseMemTotalBytes(t *testing.T) {
	cases := []struct {
		text string
		want float64
		ok   bool
	}{
		{realMemTotal, 68719476736, true},
		{"17179869184", 17179869184, true},
		{"0", 0, false},
		{"", 0, false},
		{"-1", 0, false},
		{"NaN", 0, false},
		{"+Inf", 0, false},
		{"0x10", 0, false},
		{"6.8e10", 0, false},
	}
	for _, c := range cases {
		got, ok := parseMemTotalBytes(c.text)
		if got != c.want || ok != c.ok {
			t.Errorf("parseMemTotalBytes(%q) = (%v, %v), want (%v, %v)", c.text, got, ok, c.want, c.ok)
		}
	}
}

func TestParseRAMPct(t *testing.T) {
	got, ok := parseRAMPct(realVMStat, realMemTotal)
	if !ok || got != 63.6 {
		t.Errorf("got (%v, %v), want (63.6, true)", got, ok)
	}

	noPurgeable := strings.ReplaceAll(realVMStat, "Pages purgeable:                               37518.\n", "")
	got, ok = parseRAMPct(noPurgeable, realMemTotal)
	if !ok || got != 64.5 {
		t.Errorf("without the purgeable correction got (%v, %v), want (64.5, true)", got, ok)
	}

	for _, missing := range []string{"Anonymous pages", "Pages wired down", "Pages occupied by compressor"} {
		var kept []string
		for _, line := range strings.Split(realVMStat, "\n") {
			if !strings.HasPrefix(line, missing+":") {
				kept = append(kept, line)
			}
		}
		if _, ok := parseRAMPct(strings.Join(kept, "\n"), realMemTotal); ok {
			t.Errorf("a dump without %q must omit itself", missing)
		}
	}

	if _, ok := parseRAMPct(realVMStat, "0"); ok {
		t.Error("an unusable denominator must omit the reading")
	}
	if _, ok := parseRAMPct("nothing here", realMemTotal); ok {
		t.Error("an unusable vm_stat must omit the reading")
	}

	tiny := "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n" +
		"Pages wired down: 1000000.\nAnonymous pages: 1000000.\n" +
		"Pages occupied by compressor: 1000000.\nPages purgeable: 0.\n"
	if got, ok := parseRAMPct(tiny, "1073741824"); !ok || got != 100 {
		t.Errorf("an impossible ratio got (%v, %v), want (100, true)", got, ok)
	}
}

func TestCollectHardware(t *testing.T) {
	got := collectHardware(fakeRunner{out: fakeProbes}, "darwin")
	want := map[string]any{"battery_pct": 87, "ac_power": true, "cpu_pct": 20.0, "ram_pct": 63.6}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("hardware = %v, want %v", got, want)
	}

	if got := collectHardware(fakeRunner{out: fakeProbes}, "linux"); !reflect.DeepEqual(got, map[string]any{}) {
		t.Errorf("a non-darwin host = %v, want an empty map", got)
	}

	if got := collectHardware(fakeRunner{}, "darwin"); !reflect.DeepEqual(got, map[string]any{}) {
		t.Errorf("a host where every probe fails = %v, want an empty map", got)
	}

	partial := map[string]string{
		"pmset -g batt": "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t42%; discharging",
		"vm_stat":       realVMStat,
	}
	got = collectHardware(fakeRunner{out: partial}, "darwin")
	if want := (map[string]any{"battery_pct": 42, "ac_power": false}); !reflect.DeepEqual(got, want) {
		t.Errorf("hardware = %v, want %v (ram needs BOTH memory probes)", got, want)
	}
}

func TestReadMachineName(t *testing.T) {
	if got := readMachineName(fakeRunner{out: fakeProbes}); got != "Seth's MacBook Pro" {
		t.Errorf("machine = %q, want %q", got, "Seth's MacBook Pro")
	}

	hostname, err := os.Hostname()
	if err != nil {
		t.Skipf("no hostname on this host: %v", err)
	}
	if got := readMachineName(fakeRunner{}); got != hostname {
		t.Errorf("a failed scutil = %q, want the OS hostname %q", got, hostname)
	}
	blank := fakeRunner{out: map[string]string{"scutil --get ComputerName": "  \n"}}
	if got := readMachineName(blank); got != hostname {
		t.Errorf("a blank ComputerName = %q, want the OS hostname %q", got, hostname)
	}
}

func TestBuildTelemetryPayload(t *testing.T) {
	got, err := buildTelemetryPayload("warden-1", "linux/amd64", "Seth's MacBook Pro",
		map[string]any{"cpu_pct": 20.0},
		map[string]string{"ocwarden": "sha-w"},
		map[string]any{"present": true},
		"anchor", "in_effect",
		map[string]any{"claude": true})
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	want := map[string]any{
		"platform":       "linux/amd64",
		"machine":        "Seth's MacBook Pro",
		"hardware":       map[string]any{"cpu_pct": 20.0},
		"binaries":       map[string]string{"ocwarden": "sha-w"},
		"claude":         map[string]any{"present": true},
		"warden_shape":   "anchor",
		"cutover_effect": "in_effect",
		"runtimes":       map[string]any{"claude": true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("payload = %v, want %v", got, want)
	}

	got, err = buildTelemetryPayload("warden-1", "linux/arm64", "", nil, nil, nil, "", "", nil)
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	if want := map[string]any{"platform": "linux/arm64"}; !reflect.DeepEqual(got, want) {
		t.Errorf("payload = %v, want only the platform (the id is never a body key)", got)
	}

	for _, id := range []string{"", "   "} {
		got, err := buildTelemetryPayload(id, "linux/amd64", "Seth's MacBook Pro", map[string]any{"cpu_pct": 20.0},
			nil, nil, "", "")
		if got != nil {
			t.Errorf("payload = %v, want nil", got)
		}
		wantErr := "agent id is required (an unidentified warden has nothing to report)"
		if err == nil || err.Error() != wantErr {
			t.Errorf("err = %v, want %q", err, wantErr)
		}
	}
}

func TestHttpPoster(t *testing.T) {
	var got *http.Request
	var body []byte
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		got = r
		body, _ = io.ReadAll(r.Body)
		return &http.Response{
			StatusCode: 200,
			Body:       io.NopCloser(strings.NewReader(`{"ok":true,"stored":1}`)),
			Header:     http.Header{},
		}, nil
	})}

	post := httpPoster(client, "http://127.0.0.1:7755", "jwt-warden")
	status, reply := post("/api/monitoring/telemetry", map[string]any{"machine": "Seth's MacBook Pro"})
	if status != 200 {
		t.Errorf("status = %d, want 200", status)
	}
	if want := (map[string]any{"ok": true, "stored": 1.0}); !reflect.DeepEqual(reply, want) {
		t.Errorf("reply = %v, want %v", reply, want)
	}
	if got.Method != http.MethodPost || got.URL.String() != "http://127.0.0.1:7755/api/monitoring/telemetry" {
		t.Errorf("request = %s %s, want POST http://127.0.0.1:7755/api/monitoring/telemetry", got.Method, got.URL)
	}
	wantHeaders := map[string]string{
		"User-Agent":    "ocwarden/0.1",
		"Accept":        "application/json",
		"Content-Type":  "application/json",
		"Authorization": "Bearer jwt-warden",
	}
	for k, want := range wantHeaders {
		if v := got.Header.Get(k); v != want {
			t.Errorf("header %s = %q, want %q", k, v, want)
		}
	}
	if string(body) != `{"machine":"Seth's MacBook Pro"}` {
		t.Errorf("body = %s, want the marshalled payload", body)
	}

	tokenless := httpPoster(client, "http://127.0.0.1:7755", "")
	tokenless("/api/monitoring/telemetry", map[string]any{})
	if v := got.Header.Get("Authorization"); v != "" {
		t.Errorf("Authorization = %q, want no header at all", v)
	}

	failing := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, errors.New("connection refused")
	})}
	if status, reply := httpPoster(failing, "http://127.0.0.1:7755", "t")("/x", map[string]any{}); status != 0 || reply != nil {
		t.Errorf("a transport fault = (%d, %v), want (0, nil)", status, reply)
	}

	if status, reply := post("/x", map[string]any{"ch": make(chan int)}); status != 0 || reply != nil {
		t.Errorf("an unmarshallable payload = (%d, %v), want (0, nil)", status, reply)
	}

	if status, reply := httpPoster(client, "://bad", "t")("/x", map[string]any{}); status != 0 || reply != nil {
		t.Errorf("an unbuildable request = (%d, %v), want (0, nil)", status, reply)
	}

	nonJSON := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 502, Body: io.NopCloser(strings.NewReader("<html>bad gateway")), Header: http.Header{}}, nil
	})}
	if status, reply := httpPoster(nonJSON, "http://127.0.0.1:7755", "t")("/x", map[string]any{}); status != 502 || reply != nil {
		t.Errorf("a non-JSON body = (%d, %v), want (502, nil)", status, reply)
	}
}

func TestErrorMessageOf(t *testing.T) {
	cases := []struct {
		name string
		body map[string]any
		want string
	}{
		{"the server envelope", map[string]any{"error": map[string]any{
			"code": "unprocessable", "message": "  agent_id: unknown field  ",
		}}, "agent_id: unknown field"},
		{"no envelope", map[string]any{"ok": true}, ""},
		{"a non-object envelope", map[string]any{"error": "boom"}, ""},
		{"a non-string message", map[string]any{"error": map[string]any{"message": 42}}, ""},
		{"a nil body", nil, ""},
	}
	for _, c := range cases {
		if got := errorMessageOf(c.body); got != c.want {
			t.Errorf("%s: errorMessageOf = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestNextBackoff(t *testing.T) {
	cases := []struct{ cur, want time.Duration }{
		{0, 2 * time.Second},
		{-time.Second, 2 * time.Second},
		{time.Second, 2 * time.Second},
		{2 * time.Second, 4 * time.Second},
		{16 * time.Second, 32 * time.Second},
		{32 * time.Second, 60 * time.Second},
		{60 * time.Second, 60 * time.Second},
		{5 * time.Minute, 60 * time.Second},
	}
	for _, c := range cases {
		if got := nextBackoff(c.cur); got != c.want {
			t.Errorf("nextBackoff(%v) = %v, want %v", c.cur, got, c.want)
		}
	}
}

func TestRunOnce(t *testing.T) {
	cfg := Config{Base: "http://127.0.0.1:7755", Token: "jwt-warden", ID: "warden-1"}
	hardware := func() map[string]any { return map[string]any{"cpu_pct": 20.0} }
	machine := func() string { return "Seth's MacBook Pro" }

	t.Run("a full cycle posts the assembled body", func(t *testing.T) {
		var paths []string
		var payloads []map[string]any
		post := func(path string, payload map[string]any) (int, map[string]any) {
			paths = append(paths, path)
			payloads = append(payloads, payload)
			return 200, map[string]any{"ok": true}
		}
		got := runOnce(cfg, hardware, machine, post,
			func() map[string]string { return map[string]string{"ocwarden": "sha-w"} },
			func() map[string]any { return map[string]any{"present": true} },
			func() string { return "anchor" },
			func() string { return "in_effect" },
			func() map[string]any { return map[string]any{"root_bytes": int64(1024)} },
			func() map[string]any { return map[string]any{"claude": true} })
		if want := (ReportResult{Posted: true, Status: 200, Reason: "posted", LoginCheckInterval: 300 * time.Second, LoginRecheckInterval: 30 * time.Second, DiskUsageInterval: time.Hour, LogKeepDays: 30}); got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
		if want := []string{"/api/monitoring/telemetry"}; !reflect.DeepEqual(paths, want) {
			t.Errorf("paths = %v, want %v", paths, want)
		}
		want := []map[string]any{{
			"platform":       mainTestPlatform,
			"machine":        "Seth's MacBook Pro",
			"hardware":       map[string]any{"cpu_pct": 20.0},
			"binaries":       map[string]string{"ocwarden": "sha-w"},
			"claude":         map[string]any{"present": true},
			"warden_shape":   "anchor",
			"cutover_effect": "in_effect",
			"runtimes":       map[string]any{"claude": true},
			"disk_usage":     map[string]any{"root_bytes": int64(1024)},
		}}
		if !reflect.DeepEqual(payloads, want) {
			t.Errorf("payload = %v, want %v", payloads, want)
		}
	})

	t.Run("under a receipt's login check and recheck intervals, the result carries them; otherwise the 300s and 30s defaults", func(t *testing.T) {
		for _, c := range []struct {
			name        string
			receipt     map[string]any
			want        time.Duration
			wantRecheck time.Duration
		}{
			{"in range", map[string]any{"login_check_interval_secs": 90.0, "login_recheck_interval_secs": 120.0}, 90 * time.Second, 120 * time.Second},
			{"floor", map[string]any{"login_check_interval_secs": 30.0, "login_recheck_interval_secs": 30.0}, 30 * time.Second, 30 * time.Second},
			{"ceiling", map[string]any{"login_check_interval_secs": 3600.0, "login_recheck_interval_secs": 3600.0}, 3600 * time.Second, 3600 * time.Second},
			{"below the floor", map[string]any{"login_check_interval_secs": 29.0, "login_recheck_interval_secs": 29.0}, 300 * time.Second, 30 * time.Second},
			{"above the ceiling", map[string]any{"login_check_interval_secs": 3601.0, "login_recheck_interval_secs": 3601.0}, 300 * time.Second, 30 * time.Second},
			{"fractional", map[string]any{"login_check_interval_secs": 45.5, "login_recheck_interval_secs": 45.5}, 300 * time.Second, 30 * time.Second},
			{"null", map[string]any{"login_check_interval_secs": nil, "login_recheck_interval_secs": nil}, 300 * time.Second, 30 * time.Second},
			{"a string", map[string]any{"login_check_interval_secs": "60", "login_recheck_interval_secs": "60"}, 300 * time.Second, 30 * time.Second},
			{"missing", map[string]any{"agent_id": "warden-1"}, 300 * time.Second, 30 * time.Second},
			{"only the recheck", map[string]any{"login_recheck_interval_secs": 600.0}, 300 * time.Second, 600 * time.Second},
		} {
			post := func(string, map[string]any) (int, map[string]any) { return 200, c.receipt }
			got := runOnce(cfg, hardware, machine, post, nil, nil, nil, nil, nil)
			want := ReportResult{Posted: true, Status: 200, Reason: "posted", LoginCheckInterval: c.want, LoginRecheckInterval: c.wantRecheck, DiskUsageInterval: time.Hour, LogKeepDays: 30}
			if got != want {
				t.Errorf("%s: result = %+v, want %+v", c.name, got, want)
			}
		}
	})

	t.Run("under a receipt's disk usage interval, the result carries it when it is a whole number of seconds in 600..86400; otherwise one hour", func(t *testing.T) {
		for _, c := range []struct {
			name    string
			receipt map[string]any
			want    time.Duration
		}{
			{"in range", map[string]any{"disk_usage_interval_secs": 7200.0}, 7200 * time.Second},
			{"floor", map[string]any{"disk_usage_interval_secs": 600.0}, 600 * time.Second},
			{"ceiling", map[string]any{"disk_usage_interval_secs": 86400.0}, 86400 * time.Second},
			{"below the floor", map[string]any{"disk_usage_interval_secs": 599.0}, time.Hour},
			{"above the ceiling", map[string]any{"disk_usage_interval_secs": 86401.0}, time.Hour},
			{"fractional", map[string]any{"disk_usage_interval_secs": 900.5}, time.Hour},
			{"null", map[string]any{"disk_usage_interval_secs": nil}, time.Hour},
			{"a string", map[string]any{"disk_usage_interval_secs": "7200"}, time.Hour},
			{"missing", map[string]any{"login_check_interval_secs": 90.0}, time.Hour},
		} {
			post := func(string, map[string]any) (int, map[string]any) { return 200, c.receipt }
			got := runOnce(cfg, hardware, machine, post, nil, nil, nil, nil, nil)
			want := ReportResult{Posted: true, Status: 200, Reason: "posted",
				LoginCheckInterval: 300 * time.Second, LoginRecheckInterval: 30 * time.Second, DiskUsageInterval: c.want, LogKeepDays: 30}
			if c.name == "missing" {
				want.LoginCheckInterval = 90 * time.Second
			}
			if got != want {
				t.Errorf("%s: result = %+v, want %+v", c.name, got, want)
			}
		}
	})

	t.Run("under a receipt's log_keep_days, the result carries it when it is a whole number of days in 1..365; otherwise 30", func(t *testing.T) {
		for _, c := range []struct {
			name    string
			receipt map[string]any
			want    int
		}{
			{"in range", map[string]any{"log_keep_days": 7.0}, 7},
			{"floor", map[string]any{"log_keep_days": 1.0}, 1},
			{"ceiling", map[string]any{"log_keep_days": 365.0}, 365},
			{"below the floor", map[string]any{"log_keep_days": 0.0}, 30},
			{"above the ceiling", map[string]any{"log_keep_days": 366.0}, 30},
			{"fractional", map[string]any{"log_keep_days": 7.5}, 30},
			{"null", map[string]any{"log_keep_days": nil}, 30},
			{"a string", map[string]any{"log_keep_days": "7"}, 30},
			{"missing", map[string]any{}, 30},
		} {
			post := func(string, map[string]any) (int, map[string]any) { return 200, c.receipt }
			got := runOnce(cfg, hardware, machine, post, nil, nil, nil, nil, nil)
			want := ReportResult{Posted: true, Status: 200, Reason: "posted",
				LoginCheckInterval: 300 * time.Second, LoginRecheckInterval: 30 * time.Second, DiskUsageInterval: time.Hour, LogKeepDays: c.want}
			if got != want {
				t.Errorf("%s: result = %+v, want %+v", c.name, got, want)
			}
		}
	})

	t.Run("a disk-usage-only cycle still posts", func(t *testing.T) {
		var payloads []map[string]any
		post := func(_ string, payload map[string]any) (int, map[string]any) {
			payloads = append(payloads, payload)
			return 200, nil
		}
		got := runOnce(cfg, func() map[string]any { return nil }, func() string { return "" }, post,
			nil, nil, nil, nil, func() map[string]any { return map[string]any{"disk_free_bytes": int64(5)} })
		if want := (ReportResult{Posted: true, Status: 200, Reason: "posted", LoginCheckInterval: 300 * time.Second, LoginRecheckInterval: 30 * time.Second, DiskUsageInterval: time.Hour, LogKeepDays: 30}); got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
		want := []map[string]any{{"platform": mainTestPlatform, "disk_usage": map[string]any{"disk_free_bytes": int64(5)}}}
		if !reflect.DeepEqual(payloads, want) {
			t.Errorf("payload = %v, want %v", payloads, want)
		}
	})

	t.Run("a mis-wired warden posts nothing", func(t *testing.T) {
		post := func(string, map[string]any) (int, map[string]any) {
			t.Error("a mis-wired warden must not POST")
			return 200, nil
		}
		for _, c := range []struct {
			name string
			cfg  Config
		}{
			{"no token", Config{ID: "warden-1"}},
			{"no id", Config{Token: "jwt-warden"}},
		} {
			got := runOnce(c.cfg, hardware, machine, post, nil, nil, nil, nil, nil)
			if want := (ReportResult{Reason: "no OC_TOKEN/OC_ID"}); got != want {
				t.Errorf("%s: result = %+v, want %+v", c.name, got, want)
			}
		}
	})

	t.Run("a cycle that probed nothing skips the POST", func(t *testing.T) {
		post := func(string, map[string]any) (int, map[string]any) {
			t.Error("an empty body must never be POSTed")
			return 200, nil
		}
		got := runOnce(cfg, func() map[string]any { return nil }, machine, post,
			func() map[string]string { return nil }, func() map[string]any { return nil },
			func() string { return "" }, func() string { return "" }, func() map[string]any { return nil })
		if want := (ReportResult{Reason: "no hardware probed (skip POST)"}); got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
	})

	t.Run("a fingerprints-only cycle still posts", func(t *testing.T) {
		var payloads []map[string]any
		post := func(_ string, payload map[string]any) (int, map[string]any) {
			payloads = append(payloads, payload)
			return 200, nil
		}
		got := runOnce(cfg, func() map[string]any { return nil }, func() string { return "" }, post,
			func() map[string]string { return map[string]string{"ocagent": "sha-a"} }, nil, nil, nil, nil)
		if want := (ReportResult{Posted: true, Status: 200, Reason: "posted", LoginCheckInterval: 300 * time.Second, LoginRecheckInterval: 30 * time.Second, DiskUsageInterval: time.Hour, LogKeepDays: 30}); got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
		want := []map[string]any{{"platform": mainTestPlatform, "binaries": map[string]string{"ocagent": "sha-a"}}}
		if !reflect.DeepEqual(payloads, want) {
			t.Errorf("payload = %v, want %v", payloads, want)
		}
	})

	t.Run("a refusal carries the server's own explanation", func(t *testing.T) {
		post := func(string, map[string]any) (int, map[string]any) {
			return 422, map[string]any{"error": map[string]any{
				"code": "unprocessable", "message": "agent_id: unknown field",
			}}
		}
		got := runOnce(cfg, hardware, machine, post, nil, nil, nil, nil, nil)
		want := ReportResult{Status: 422, Reason: "post status 422: agent_id: unknown field"}
		if got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
	})

	t.Run("a transport fault reports the falsy status", func(t *testing.T) {
		post := func(string, map[string]any) (int, map[string]any) { return 0, nil }
		got := runOnce(cfg, hardware, machine, post, nil, nil, nil, nil, nil)
		if want := (ReportResult{Status: 0, Reason: "post status 0"}); got != want {
			t.Errorf("result = %+v, want %+v", got, want)
		}
	})
}

func TestRun(t *testing.T) {
	cfg := Config{Base: "http://127.0.0.1:7755", Token: "jwt-warden", ID: "warden-1"}
	hardware := func() map[string]any { return map[string]any{"cpu_pct": 20.0} }
	machine := func() string { return "Seth's MacBook Pro" }

	t.Run("a mis-wired warden logs one line and exits clean", func(t *testing.T) {
		var out bytes.Buffer
		rc := run(context.Background(), Config{}, hardware, machine,
			func(string, map[string]any) (int, map[string]any) {
				t.Error("a mis-wired warden must not POST")
				return 200, nil
			}, nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { t.Error("must not sleep"); return true },
			1, &out, nil, nil)
		if rc != 0 {
			t.Errorf("rc = %d, want 0", rc)
		}
		want := "[ocwarden] run: no OC_TOKEN/OC_ID — nothing to report; exiting.\n"
		if out.String() != want {
			t.Errorf("out = %q, want %q", out.String(), want)
		}
	})

	t.Run("a single successful cycle waits the throttle and says nothing", func(t *testing.T) {
		var out bytes.Buffer
		var waits []time.Duration
		posts := 0
		rc := run(context.Background(), cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) { posts++; return 200, nil },
			nil, nil, nil, nil,
			func(_ context.Context, d time.Duration) bool { waits = append(waits, d); return true },
			1, &out, nil, nil)
		if rc != 0 || posts != 1 {
			t.Errorf("rc = %d, posts = %d, want 0 and 1", rc, posts)
		}
		if want := []time.Duration{30 * time.Second}; !reflect.DeepEqual(waits, want) {
			t.Errorf("waits = %v, want %v", waits, want)
		}
		if out.String() != "" {
			t.Errorf("out = %q, want silence", out.String())
		}
	})

	t.Run("the disk-usage pass rotates no log before a heartbeat is accepted, then prunes by the accepted receipt's log_keep_days; a refused heartbeat changes nothing", func(t *testing.T) {
		dir := t.TempDir()
		f, path := logRotateTestLog(t, dir)
		logRotateTestWrite(t, f, "monday\n")
		logRotateTestTouch(t, dir, "ocwarden.out.log.2026-12-07", "ocwarden.out.log.2026-12-06")
		disk := newDiskUsageReporter(func() map[string]any { return map[string]any{} })
		disk.now = func() time.Time { return time.Date(2026, 12, 9, 0, 30, 0, 0, logRotateTestZone) }
		disk.logs = &logRotator{
			logs: []dailyLog{{path: path, fds: []int{int(f.Fd())}}},
			birthTime: func(fs.FileInfo) (time.Time, bool) {
				return time.Date(2026, 12, 1, 0, 0, 0, 0, logRotateTestZone), true
			},
			open: openLogForAppend,
			dup:  dupOnto,
			logf: func(string, ...any) {},
		}
		onePass := func() { disk.run(context.Background(), func(context.Context, time.Duration) bool { return false }) }
		heartbeat := func(status int, body map[string]any) {
			var out bytes.Buffer
			run(context.Background(), cfg, hardware, machine,
				func(string, map[string]any) (int, map[string]any) { return status, body },
				nil, nil, nil, nil, func(context.Context, time.Duration) bool { return true }, 1, &out, nil, disk)
		}
		untouched := map[string]string{
			"ocwarden.out.log":            "monday\n",
			"ocwarden.out.log.2026-12-07": "ocwarden.out.log.2026-12-07",
			"ocwarden.out.log.2026-12-06": "ocwarden.out.log.2026-12-06",
		}

		onePass()
		logRotateTestWant(t, dir, untouched)

		heartbeat(422, map[string]any{"log_keep_days": 2.0})
		onePass()
		logRotateTestWant(t, dir, untouched)

		heartbeat(200, map[string]any{"log_keep_days": 2.0})
		onePass()
		logRotateTestWant(t, dir, map[string]string{
			"ocwarden.out.log":            "",
			"ocwarden.out.log.2026-12-08": "monday\n",
			"ocwarden.out.log.2026-12-07": "ocwarden.out.log.2026-12-07",
		})
	})

	t.Run("under accepted heartbeats, each receipt's interval reaches the login check; a refused one does not", func(t *testing.T) {
		var out bytes.Buffer
		var applied [][2]time.Duration
		replies := []struct {
			status int
			body   map[string]any
		}{
			{200, map[string]any{"login_check_interval_secs": 60.0, "login_recheck_interval_secs": 90.0}},
			{422, map[string]any{"error": map[string]any{"message": "bad"}}},
			{200, map[string]any{}},
		}
		posts := 0
		run(context.Background(), cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) {
				r := replies[posts]
				posts++
				return r.status, r.body
			}, nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { return true },
			3, &out, func(check, recheck time.Duration) { applied = append(applied, [2]time.Duration{check, recheck}) }, nil)
		if want := [][2]time.Duration{{60 * time.Second, 90 * time.Second}, {300 * time.Second, 30 * time.Second}}; !reflect.DeepEqual(applied, want) {
			t.Errorf("applied intervals = %v, want %v", applied, want)
		}
	})

	t.Run("each heartbeat carries the latest finished disk usage, none before the first; an accepted receipt's interval reaches the next wait, a refused one does not", func(t *testing.T) {
		measured := 0
		disk := newDiskUsageReporter(func() map[string]any {
			measured++
			return map[string]any{"root_bytes": int64(measured * 1024)}
		})
		var bodies []map[string]any
		replies := []struct {
			status int
			body   map[string]any
		}{
			{200, map[string]any{"disk_usage_interval_secs": 1800.0}},
			{200, map[string]any{"disk_usage_interval_secs": 7200.0}},
			{422, map[string]any{"error": map[string]any{"message": "bad"}}},
		}
		post := func(_ string, payload map[string]any) (int, map[string]any) {
			bodies = append(bodies, payload)
			r := replies[len(bodies)-1]
			return r.status, r.body
		}
		var out bytes.Buffer
		run(context.Background(), cfg, hardware, machine, post, nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { return true }, 1, &out, nil, disk)
		disk.run(context.Background(), func(context.Context, time.Duration) bool { return false })
		run(context.Background(), cfg, hardware, machine, post, nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { return true }, 2, &out, nil, disk)

		want := []map[string]any{
			{"platform": mainTestPlatform, "machine": "Seth's MacBook Pro", "hardware": map[string]any{"cpu_pct": 20.0}},
			{"platform": mainTestPlatform, "machine": "Seth's MacBook Pro", "hardware": map[string]any{"cpu_pct": 20.0}, "disk_usage": map[string]any{"root_bytes": int64(1024)}},
			{"platform": mainTestPlatform, "machine": "Seth's MacBook Pro", "hardware": map[string]any{"cpu_pct": 20.0}, "disk_usage": map[string]any{"root_bytes": int64(1024)}},
		}
		if !reflect.DeepEqual(bodies, want) {
			t.Errorf("bodies =\n  %v\nwant\n  %v", bodies, want)
		}
		start := time.Unix(1790000000, 0)
		clock := newFakeClock(start)
		disk.now = clock.now
		before := measured
		disk.run(context.Background(), func(_ context.Context, d time.Duration) bool {
			if measured == before+2 {
				return false
			}
			clock.advance(d)
			return true
		})
		if gap := clock.now().Sub(start); gap != 7200*time.Second {
			t.Errorf("next disk usage measurement %v after the first, want 2h0m0s", gap)
		}
	})

	t.Run("a refused heartbeat is logged and backs off, doubling each time", func(t *testing.T) {
		var out bytes.Buffer
		var waits []time.Duration
		rc := run(context.Background(), cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) {
				return 422, map[string]any{"error": map[string]any{"message": "agent_id: unknown field"}}
			}, nil, nil, nil, nil,
			func(_ context.Context, d time.Duration) bool { waits = append(waits, d); return true },
			3, &out, nil, nil)
		if rc != 0 {
			t.Errorf("rc = %d, want 0", rc)
		}
		if want := []time.Duration{time.Second, 2 * time.Second, 4 * time.Second}; !reflect.DeepEqual(waits, want) {
			t.Errorf("waits = %v, want %v", waits, want)
		}
		line := "[ocwarden] telemetry: post status 422: agent_id: unknown field (report NOT stored)\n"
		if want := strings.Repeat(line, 3); out.String() != want {
			t.Errorf("out = %q, want %q", out.String(), want)
		}
	})

	t.Run("a server that is simply down stays quiet on the throttle", func(t *testing.T) {
		var out bytes.Buffer
		var waits []time.Duration
		run(context.Background(), cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) { return 0, nil },
			nil, nil, nil, nil,
			func(_ context.Context, d time.Duration) bool { waits = append(waits, d); return true },
			2, &out, nil, nil)
		if want := []time.Duration{30 * time.Second, 30 * time.Second}; !reflect.DeepEqual(waits, want) {
			t.Errorf("waits = %v, want %v", waits, want)
		}
		if out.String() != "" {
			t.Errorf("out = %q, want silence (a down server is expected)", out.String())
		}
	})

	t.Run("a cancelled context ends the loop without a cycle", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		var out bytes.Buffer
		rc := run(ctx, cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) {
				t.Error("a cancelled run must not POST")
				return 200, nil
			}, nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { t.Error("must not sleep"); return true },
			0, &out, nil, nil)
		if rc != 0 || out.String() != "" {
			t.Errorf("rc = %d, out = %q, want 0 and silence", rc, out.String())
		}
	})

	t.Run("a cancellation during the wait ends the forever loop", func(t *testing.T) {
		var out bytes.Buffer
		posts := 0
		rc := run(context.Background(), cfg, hardware, machine,
			func(string, map[string]any) (int, map[string]any) { posts++; return 200, nil },
			nil, nil, nil, nil,
			func(context.Context, time.Duration) bool { return false },
			0, &out, nil, nil)
		if rc != 0 || posts != 1 {
			t.Errorf("rc = %d, posts = %d, want 0 and 1", rc, posts)
		}
	})
}

func TestSleepUntilOrKick(t *testing.T) {
	t.Run("under a pending kick, an hour's sleep ends at once and reports true", func(t *testing.T) {
		kick := make(chan struct{}, 1)
		kick <- struct{}{}
		start := time.Now()
		if !sleepUntilOrKick(context.Background(), time.Hour, kick) {
			t.Error("a kicked sleep must report true")
		}
		if elapsed := time.Since(start); elapsed > 5*time.Second {
			t.Errorf("returned after %v, want at once", elapsed)
		}
	})

	t.Run("under no kick, the sleep runs its full length", func(t *testing.T) {
		start := time.Now()
		if !sleepUntilOrKick(context.Background(), 30*time.Millisecond, make(chan struct{})) {
			t.Error("a full sleep must report true")
		}
		if elapsed := time.Since(start); elapsed < 30*time.Millisecond {
			t.Errorf("returned after %v, want at least 30ms", elapsed)
		}
	})

	t.Run("under a cancelled ctx, it reports false", func(t *testing.T) {
		cancelled, cancel := context.WithCancel(context.Background())
		cancel()
		if sleepUntilOrKick(cancelled, time.Hour, make(chan struct{})) {
			t.Error("a cancelled ctx must report false")
		}
	})
}

func TestSleepUntil(t *testing.T) {
	start := time.Now()
	if !sleepUntil(context.Background(), 30*time.Millisecond) {
		t.Error("a full sleep must report true")
	}
	if elapsed := time.Since(start); elapsed < 30*time.Millisecond {
		t.Errorf("returned after %v, want at least 30ms", elapsed)
	}

	if !sleepUntil(context.Background(), 0) {
		t.Error("a non-positive duration on a live ctx must report true")
	}
	if !sleepUntil(context.Background(), -time.Second) {
		t.Error("a negative duration on a live ctx must report true")
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if sleepUntil(cancelled, time.Hour) {
		t.Error("a cancelled ctx must report false")
	}
	if sleepUntil(cancelled, 0) {
		t.Error("a cancelled ctx must report false even with no duration")
	}

	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(10 * time.Millisecond); cancel() }()
	start = time.Now()
	if sleepUntil(ctx, time.Hour) {
		t.Error("a cancellation mid-sleep must report false")
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("returned after %v, want promptly after the cancel", elapsed)
	}
}

func TestWaitGraceful(t *testing.T) {
	var empty sync.WaitGroup
	start := time.Now()
	waitGraceful(&empty, time.Hour)
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Errorf("an empty group took %v, want an immediate return", elapsed)
	}

	var drains sync.WaitGroup
	drains.Add(1)
	go func() { time.Sleep(10 * time.Millisecond); drains.Done() }()
	start = time.Now()
	waitGraceful(&drains, time.Hour)
	if elapsed := time.Since(start); elapsed < 10*time.Millisecond || elapsed > 5*time.Second {
		t.Errorf("a draining group took %v, want ~10ms", elapsed)
	}

	var wedged sync.WaitGroup
	wedged.Add(1)
	start = time.Now()
	waitGraceful(&wedged, 30*time.Millisecond)
	elapsed := time.Since(start)
	if elapsed < 30*time.Millisecond || elapsed > 5*time.Second {
		t.Errorf("a wedged group took %v, want the 30ms grace bound", elapsed)
	}
	wedged.Done()
}

func TestWireUpdaterSeams(t *testing.T) {
	transport := &sseTransport{}
	up := &updater{kick: make(chan struct{}, 1)}
	wireUpdaterSeams(transport, up)

	transport.onConnect()
	if len(up.kick) != 1 {
		t.Error("a reconnect must wake the self-update reconcile")
	}
	if up.updateDemanded.Load() {
		t.Error("a reconnect must not demand a full check of refused programs")
	}
	if up.renewDemanded.Load() {
		t.Error("a reconnect must not raise the credential-renewal demand")
	}
	<-up.kick

	transport.deps.Update()
	if len(up.kick) != 1 {
		t.Error("the update verb must wake the self-update reconcile")
	}
	if !up.updateDemanded.Load() {
		t.Error("the update verb must demand a full check of refused programs")
	}
	if up.renewDemanded.Load() {
		t.Error("the update verb must not raise the credential-renewal demand")
	}
	<-up.kick

	transport.deps.Renew()
	if !up.renewDemanded.Load() {
		t.Error("the renew verb must raise the credential-renewal demand on the updater it was given")
	}
	if len(up.kick) != 1 {
		t.Error("the renew verb must also wake the poll loop")
	}
}

type keepWardenRunner struct {
	*wardenRunner
	*keepShellRunner
}

func TestWireLoginCheck(t *testing.T) {
	root := t.TempDir()
	t.Setenv("PATH", filepath.Join(root, "nothing-here"))

	t.Run("under receipt intervals, the login check re-runs on the check interval while logged in and on the recheck interval while logged out", func(t *testing.T) {
		codexBin := stageBinary(t, filepath.Join(root, "bin", "codex"), "#!/bin/sh\n")
		codexArgv := codexBin + " login status"
		runner := &wardenRunner{script: map[string]wardenRun{codexArgv: {out: "Logged in"}}}
		env := envMap(map[string]string{"HOME": root, "OC_CODEX_BIN": codexBin, "OC_CLAUDE_CRED_CHECK": "0"})
		_, login, setIntervals := wireLoginCheck(Config{}, env, runner, "linux", nil, nil)
		clock := time.Unix(1_000_000, 0)
		login.now = func() time.Time { return clock }

		login.state()
		setIntervals(60*time.Second, 90*time.Second)
		runner.script[codexArgv] = wardenRun{err: errors.New("exit status 1: not logged in")}
		var runs []int
		for _, step := range []time.Duration{59 * time.Second, 1 * time.Second, 89 * time.Second, 1 * time.Second} {
			clock = clock.Add(step)
			login.state()
			runs = append(runs, len(runner.calls))
		}
		if want := []int{1, 2, 2, 3}; !reflect.DeepEqual(runs, want) {
			t.Errorf("cumulative runs = %v, want %v", runs, want)
		}
	})

	t.Run("under a spawn, the login check runs now: a logged-out verdict refuses it, an unknown one launches, and either is what the next heartbeat reports, sent at once", func(t *testing.T) {
		box := t.TempDir()
		exe, err := os.Executable()
		if err != nil {
			t.Fatalf("executable: %v", err)
		}
		ocagent := filepath.Join(filepath.Dir(exe), "ocagent")
		if err := os.WriteFile(ocagent, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Skipf("cannot publish an ocagent beside the test binary: %v", err)
		}
		t.Cleanup(func() { os.Remove(ocagent) })
		claudeOut := stageBinary(t, filepath.Join(box, "out", "claude"), "#!/bin/sh\nprintf '{\"loggedIn\":false}'\nexit 1\n")
		claudeNull := stageBinary(t, filepath.Join(box, "null", "claude"), "#!/bin/sh\nprintf '{\"loggedIn\":null}'\n")
		codexBin := stageBinary(t, filepath.Join(box, "bin", "codex"), "#!/bin/sh\n")
		codexArgv := codexBin + " login status"
		no := false
		const launchFailed = "spawn_exec_failed: tmux new-session: no tmux in this test"
		cases := []struct {
			name, claudeBin, runtime string
			codex                    wardenRun
			hatch                    bool
			wantReason               string
			wantState                loginState
			wantKick                 bool
		}{
			{name: "claude logged out", claudeBin: claudeOut, runtime: "claude",
				wantReason: "claude_not_logged_in: `claude auth status` reports logged out on this host. " +
					"Fix any one: set this member's runtime to Codex; log in with `claude` as this user; " +
					"or re-install the warden with OC_CLAUDE_CRED_CHECK=0 (shell exports do not reach it).",
				wantState: loginState{Claude: &no}, wantKick: true},
			{name: "claude unknown", claudeBin: claudeNull, runtime: "claude",
				wantReason: launchFailed, wantState: loginState{}, wantKick: true},
			{name: "claude logged out under OC_CLAUDE_CRED_CHECK=0", claudeBin: claudeOut, runtime: "claude", hatch: true,
				wantReason: launchFailed, wantKick: false},
			{name: "codex logged out", claudeBin: claudeNull, runtime: "codex", codex: wardenRun{err: exitStatus1(t, "not logged in")},
				wantReason: "codex_not_logged_in: `codex login status` failed on this host",
				wantState:  loginState{Codex: &no}, wantKick: true},
			{name: "codex check timed out", claudeBin: claudeNull, runtime: "codex", codex: wardenRun{err: errors.New("timeout after 10s")},
				wantReason: launchFailed, wantState: loginState{}, wantKick: true},
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				home := filepath.Join(box, "home-"+strings.ReplaceAll(c.name, " ", "-"))
				if err := os.MkdirAll(home, 0o700); err != nil {
					t.Fatal(err)
				}
				vars := map[string]string{
					"HOME": home, "OC_AGENT_HOME": filepath.Join(home, "agents"),
					"OC_AGENT_ENV_FILE": filepath.Join(home, "no-env-file"), "OC_AGENT_ENV_INHERIT": "0",
					"OC_CLAUDE_BIN": c.claudeBin, "OC_CODEX_BIN": codexBin,
				}
				if c.hatch {
					vars["OC_CLAUDE_CRED_CHECK"] = "0"
				}
				runner := keepWardenRunner{
					wardenRunner: &wardenRunner{
						script: map[string]wardenRun{
							"tmux -L officraft has-session -t member-m1": {err: errors.New("can't find session: member-m1")},
							codexArgv: c.codex,
						},
						fallback: wardenRun{err: errors.New("no tmux in this test")},
					},
					keepShellRunner: &keepShellRunner{},
				}
				deps, login, _ := wireLoginCheck(Config{Base: "https://station.example"}, envMap(vars), runner, "linux", nil, nil)

				got := deps.Spawn(StartParams{MemberID: "m1", PersonaContext: "p", MemberToken: "jwt",
					Role: "builder", Runtime: c.runtime, Model: "gpt-5"})

				if got.Reason != c.wantReason {
					t.Errorf("reason:\n got %q\nwant %q", got.Reason, c.wantReason)
				}
				kicked := false
				select {
				case <-login.kicked():
					kicked = true
				default:
				}
				if kicked != c.wantKick {
					t.Errorf("heartbeat kicked = %v, want %v", kicked, c.wantKick)
				}
				if !c.wantKick {
					return
				}
				checks := []int{len(runner.keepShellRunner.shells), len(runner.wardenRunner.calls)}
				state := login.state()
				if c.runtime == "claude" {
					state.Codex = nil
				} else {
					state.Claude = nil
				}
				if !reflect.DeepEqual(state, c.wantState) {
					t.Errorf("reported state = %s, want %s", fmtLogin(state), fmtLogin(c.wantState))
				}
				if c.runtime == "claude" && len(runner.keepShellRunner.shells) != checks[0] {
					t.Errorf("the heartbeat re-ran claude auth status instead of reporting the spawn's verdict")
				}
			})
		}
	})

	t.Run("under a spawn that captured the shell env, the login check runs with that env, and a later spawn's failed capture keeps it", func(t *testing.T) {
		box := t.TempDir()
		evidence := filepath.Join(box, "evidence")
		counter := filepath.Join(box, "captures")
		shell := stageBinary(t, filepath.Join(box, "bin", "zsh"), "#!/bin/sh\n"+
			`n=$(( $(/bin/cat '`+counter+`' 2>/dev/null || echo 0) + 1 ))`+"\n"+
			`echo "$n" > '`+counter+"'\n"+
			`[ "$n" -ge 2 ] && exit 1`+"\n"+
			`printf 'FROM_SHELL=capture-%s\000' "$n"`+"\n")
		claudeBin := stageBinary(t, filepath.Join(box, "bin", "claude"), "#!/bin/sh\n"+
			`printf '%s' "$FROM_SHELL" > '`+evidence+"'\n"+
			`printf '{"loggedIn":true}'`+"\n")
		exe, err := os.Executable()
		if err != nil {
			t.Fatalf("executable: %v", err)
		}
		ocagent := filepath.Join(filepath.Dir(exe), "ocagent")
		if err := os.WriteFile(ocagent, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Skipf("cannot publish an ocagent beside the test binary: %v", err)
		}
		t.Cleanup(func() { os.Remove(ocagent) })
		wardenHome := filepath.Join(box, "home")
		if err := os.MkdirAll(wardenHome, 0o700); err != nil {
			t.Fatal(err)
		}
		env := envMap(map[string]string{
			"HOME": wardenHome, "OC_AGENT_HOME": filepath.Join(box, "agents"),
			"OC_AGENT_ENV_FILE": filepath.Join(box, "no-env-file"), "OC_AGENT_ENV_SHELL": shell,
			"OC_CLAUDE_CRED_CHECK": "0", "OC_CLAUDE_BIN": claudeBin,
		})
		runner := keepWardenRunner{
			wardenRunner: &wardenRunner{
				script: map[string]wardenRun{
					"tmux -L officraft has-session -t member-m1": {err: errors.New("can't find session: member-m1")},
				},
				fallback: wardenRun{err: errors.New("no tmux in this test")},
			},
			keepShellRunner: &keepShellRunner{},
		}
		deps, login, _ := wireLoginCheck(Config{Base: "https://station.example"}, env, runner, "linux", nil, nil)

		got := deps.Spawn(StartParams{MemberID: "m1", PersonaContext: "p", MemberToken: "jwt", Role: "builder"})
		if want := (SpawnOutcome{Reason: "spawn_exec_failed: tmux new-session: no tmux in this test"}); !reflect.DeepEqual(got, want) {
			t.Fatalf("outcome = %+v, want %+v", got, want)
		}
		yes := true
		if state := login.state(); !reflect.DeepEqual(state, loginState{Claude: &yes}) {
			t.Errorf("state = %s, want claude=true codex=nil", fmtLogin(state))
		}
		raw, err := os.ReadFile(evidence)
		if err != nil {
			t.Fatalf("auth status never ran: %v", err)
		}
		if string(raw) != "capture-1" {
			t.Errorf("claude saw FROM_SHELL=%q, want the spawn's capture-1", raw)
		}

		runner.script["tmux -L officraft has-session -t member-m2"] = wardenRun{err: errors.New("can't find session: member-m2")}
		deps.Spawn(StartParams{MemberID: "m2", PersonaContext: "p", MemberToken: "jwt", Role: "builder"})
		clock := time.Now().Add(defaultLoginCheckInterval)
		login.now = func() time.Time { return clock }
		_ = os.Remove(evidence)
		login.state()
		raw, err = os.ReadFile(evidence)
		if err != nil {
			t.Fatalf("auth status did not re-run: %v", err)
		}
		if string(raw) != "capture-1" {
			t.Errorf("after a failed capture claude saw FROM_SHELL=%q, want the last good capture-1", raw)
		}
	})
}

func TestRealMain(t *testing.T) {
	t.Run("a descriptor handed over without close-on-exec is kept from children from the start", func(t *testing.T) {
		fd := openInheritableDescriptor(t)
		var out bytes.Buffer
		realMain([]string{"version"}, func(string) string { return "" }, &out)
		if got := descriptorsSeenByChild(t, fd); got != strconv.Itoa(fd)+"=closed\n" {
			t.Errorf("child saw %q, want %q", got, strconv.Itoa(fd)+"=closed\n")
		}
	})

	t.Run("no verb prints the usage banner", func(t *testing.T) {
		want := "usage: ocwarden {run [--once] | install | teardown [--canonical] | check-members <folder>}\n" +
			"  run       officraft per-machine hardware telemetry + command producer.\n" +
			"  install   install + start the warden service on this machine (launchd on macOS, systemd --user on Linux).\n" +
			"  teardown  stop + remove a namespaced warden; canonical requires --canonical.\n" +
			"  check-members  check that the programs in <folder> are the ones OffiCraft signed in its members.signed.\n"
		for _, argv := range [][]string{{}, {"serve"}, {"--help"}} {
			var out bytes.Buffer
			rc := realMain(argv, func(string) string { return "" }, &out)
			if rc != 0 || out.String() != want {
				t.Errorf("%v: rc = %d, out = %q", argv, rc, out.String())
			}
		}
	})

	t.Run("an unknown teardown flag is refused with its own usage line", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"teardown", "--yolo"}, func(string) string { return "" }, &out)
		if rc != 2 || out.String() != "usage: ocwarden teardown [--canonical]\n" {
			t.Errorf("rc = %d, out = %q, want 2 and the teardown usage", rc, out.String())
		}
	})

	t.Run("an unknown run flag is a parse refusal", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"run", "--yolo"}, func(string) string { return "" }, &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		if !strings.Contains(out.String(), "flag provided but not defined: -yolo") {
			t.Errorf("out = %q, want the flag refusal", out.String())
		}
	})

	t.Run("a malformed namespace is refused before anything is derived", func(t *testing.T) {
		var out bytes.Buffer
		env := map[string]string{"OC_NAMESPACE": "LAB", "OC_BASE": "http://127.0.0.1:7755"}
		rc := realMain([]string{"run", "--once"}, func(k string) string { return env[k] }, &out)
		want := "[ocwarden] FATAL: OC_NAMESPACE must match [a-z0-9-]{1,16}, got: \"LAB\"\n"
		if rc != 1 || out.String() != want {
			t.Errorf("rc = %d, out = %q, want 1 and %q", rc, out.String(), want)
		}
	})

	t.Run("an OC_CLAUDE_JSON the launch line cannot state is refused ahead of the station-address gate", func(t *testing.T) {
		var out bytes.Buffer
		// OC_BASE is deliberately UNSET, so the very next gate would also refuse
		// this run. Which refusal comes out is the only thing that can tell the
		// gate's POSITION apart from its mere presence: move the gate below the
		// station-address gate and the OC_BASE message wins instead.
		env := map[string]string{
			"OC_CLAUDE_JSON": "/tmp/throwaway.json",
			"HOME":           "/Users/eva",
		}
		rc := realMain([]string{"run", "--once"}, func(k string) string { return env[k] }, &out)
		if rc != 1 {
			t.Errorf("rc = %d, want 1", rc)
		}
		got := out.String()
		if !strings.HasPrefix(got, "[ocwarden] FATAL: OC_CLAUDE_JSON=") {
			t.Errorf("out = %q, want the valve refusal", got)
		}
		if strings.Contains(got, "OC_BASE is not set") {
			t.Errorf("out = %q, want the redirect refused BEFORE the station-address gate ran at all", got)
		}
		for _, want := range []string{"/tmp/throwaway.json", ".claude.json"} {
			if !strings.Contains(got, want) {
				t.Errorf("out = %q, want it to name %q", got, want)
			}
		}
	})

	t.Run("an OC_CLAUDE_JSON the launch line CAN state is not refused here", func(t *testing.T) {
		// The negative control for the refusal above: without it, a gate that
		// refuses every OC_CLAUDE_JSON reads exactly like this one does.
		var out bytes.Buffer
		env := map[string]string{
			"OC_CLAUDE_JSON": "/tmp/box/.claude.json",
			"HOME":           "/Users/eva",
		}
		rc := realMain([]string{"run", "--once"}, func(k string) string { return env[k] }, &out)
		if got := out.String(); strings.Contains(got, "OC_CLAUDE_JSON") {
			t.Errorf("out = %q, want the run to reach the station-address gate instead", got)
		}
		if rc != 1 {
			t.Errorf("rc = %d, want 1 from the station-address gate (OC_BASE is unset here)", rc)
		}
	})

	t.Run("an unset station address stops the run", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"run", "--once"}, func(string) string { return "" }, &out)
		if rc != 1 {
			t.Errorf("rc = %d, want 1", rc)
		}
		first := "[ocwarden] FATAL: OC_BASE is not set — this warden was never told which station to talk to.\n"
		last := "[ocwarden] --once: refusing and exiting non-zero (no sentinel written; the installed service halts instead)\n"
		if !strings.HasPrefix(out.String(), first) || !strings.HasSuffix(out.String(), last) {
			t.Errorf("out = %q, want the station-address refusal", out.String())
		}
	})

	t.Run("a station address with no credential exits clean without reporting", func(t *testing.T) {
		var out bytes.Buffer
		env := map[string]string{"OC_BASE": "http://127.0.0.1:7755", "HOME": t.TempDir()}
		rc := realMain([]string{"run", "--once"}, func(k string) string { return env[k] }, &out)
		want := "[ocwarden] run: no OC_TOKEN/OC_ID — nothing to report; exiting.\n"
		if rc != 0 || out.String() != want {
			t.Errorf("rc = %d, out = %q, want 0 and %q", rc, out.String(), want)
		}
	})

	t.Run("a serving warden renews its due credential, asks for the station's version, and frees its local port before a slow shutdown ends", func(t *testing.T) {
		// Issued in 1970, so both are past any lifetime. The renewed one has to be
		// due as well: the warden execs itself onto a credential that is not.
		token := func(claims, sig string) string {
			return "x." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + "." + sig
		}
		dueToken := token(`{"sub":"m-1","iat":1}`, "old")
		renewedToken := token(`{"sub":"m-1","iat":2}`, "new")
		var mu sync.Mutex
		var seen []string
		versionAsked := make(chan struct{})
		signalVersionAsked := sync.OnceFunc(func() { close(versionAsked) })
		station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+r.Header.Get("Authorization"))
			mu.Unlock()
			switch r.URL.Path {
			case "/api/events":
				holdEventStream(w, r)
			case "/api/machines/credential-policy":
				_, _ = io.WriteString(w, `{"lifetime_secs":2592000}`)
			case "/api/machines/renew-credential":
				_, _ = io.WriteString(w, `{"token":"`+renewedToken+`"}`)
			case "/api/version":
				// No version, so nothing is downloaded over the test binary.
				w.WriteHeader(http.StatusServiceUnavailable)
				signalVersionAsked()
			default:
				_, _ = io.WriteString(w, "{}")
			}
		}))
		useFreshTransports(t)
		home := plainTempDir(t)
		wardenDir := filepath.Join(home, ".officraft-serve-test", "warden")
		tokfile := filepath.Join(wardenDir, "exec-warden.tok")
		writeOwnerOnly(t, tokfile, dueToken)
		reached, release := make(chan struct{}), make(chan struct{})
		signalReached := sync.OnceFunc(func() { close(reached) })
		releaseOnce := sync.OnceFunc(func() { close(release) })
		warden := startServing(t, station.srv.URL, home, nil, func(argv string) (string, error) {
			if strings.HasSuffix(argv, "/claude --version") {
				signalReached()
				<-release
			}
			return "", errors.New("not staged in this test")
		})
		t.Cleanup(releaseOnce)

		for what, event := range map[string]chan struct{}{"ask for the station's version": versionAsked, "start its heartbeat": reached} {
			select {
			case <-event:
			case <-time.After(20 * time.Second):
				mu.Lock()
				defer mu.Unlock()
				t.Fatalf("the warden did not %s; the station saw %q; output:\n%s", what, seen, warden.out.String())
			}
		}
		mu.Lock()
		got := append([]string(nil), seen...)
		mu.Unlock()
		want := []string{
			"GET /api/events Bearer " + dueToken,
			"GET /api/machines/credential-policy Bearer " + dueToken,
			"POST /api/machines/renew-credential Bearer " + dueToken,
			"GET /api/machines Bearer " + renewedToken,
			"GET /api/version Bearer " + dueToken,
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("the station saw\n%q\nwant\n%q", got, want)
		}
		if tok := readTestFile(t, tokfile); tok != renewedToken {
			t.Errorf("token file holds %q, want the renewed credential %q", tok, renewedToken)
		}

		addr := "127.0.0.1:" + strings.TrimSpace(readTestFile(t, filepath.Join(wardenDir, "channel-local.port")))
		if ln, err := net.Listen("tcp", addr); err == nil {
			ln.Close()
			t.Fatalf("%s is free while the warden runs, want its local entry there", addr)
		}
		warden.stop()
		waitPortFree(t, addr)
		select {
		case <-warden.done:
			t.Fatal("the warden ended although its heartbeat was still held, so the free port proves nothing")
		default:
		}
		releaseOnce()
		<-warden.done
		if warden.rc != 0 {
			t.Errorf("rc = %d, want 0", warden.rc)
		}
	})

	t.Run("a serving warden checks logins at the intervals the station answers its heartbeat with", func(t *testing.T) {
		useFreshTransports(t)
		home := plainTempDir(t)
		writeOwnerOnly(t, filepath.Join(home, ".officraft-serve-test", "warden", "exec-warden.tok"), testWardenToken)
		// In a bubble the minutes pass at once. Only in-memory connections let its
		// clock move, so this warden stays off the channel, whose entry is a socket.
		synctest.Test(t, func(t *testing.T) {
			const base = "http://127.0.0.1:1"
			ln := &testChanListener{ch: make(chan net.Conn), done: make(chan struct{})}
			station := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/events":
					holdEventStream(w, r)
				case "/api/monitoring/telemetry":
					_, _ = io.WriteString(w, `{"login_check_interval_secs":120,"login_recheck_interval_secs":90}`)
				default:
					w.WriteHeader(http.StatusServiceUnavailable)
				}
			}))
			station.Listener.Close()
			station.Listener = ln
			station.Start()
			t.Cleanup(station.Close)
			intoStation := func(tr *http.Transport) {
				tr.Proxy = nil
				tr.DialContext = func(context.Context, string, string) (net.Conn, error) {
					client, server := net.Pipe()
					ln.Push(server)
					return client, nil
				}
			}
			sseTransportRoute = intoStation
			for _, tr := range []*http.Transport{http.DefaultTransport.(*http.Transport), selfUpdateTransport} {
				intoStation(tr)
				t.Cleanup(tr.CloseIdleConnections)
			}

			start := time.Now()
			var mu sync.Mutex
			checks := map[string][]time.Duration{}
			warden := startServing(t, base, home, map[string]string{"OC_CHANNEL": "off"}, func(argv string) (string, error) {
				mu.Lock()
				defer mu.Unlock()
				switch {
				case strings.HasSuffix(argv, " auth status"):
					checks["claude, logged in"] = append(checks["claude, logged in"], time.Since(start))
					return `{"loggedIn":true}`, nil
				case strings.HasSuffix(argv, "/codex login status"):
					checks["codex, no verdict"] = append(checks["codex, no verdict"], time.Since(start))
				}
				return "", errors.New("not staged in this test")
			})
			time.Sleep(4*time.Minute + time.Second)
			warden.stop()
			<-warden.done

			want := map[string][]time.Duration{
				"claude, logged in": {0, 120 * time.Second, 240 * time.Second},
				"codex, no verdict": {0, 90 * time.Second, 180 * time.Second},
			}
			if !reflect.DeepEqual(checks, want) {
				t.Errorf("login checks ran at %v, want %v", checks, want)
			}
			if warden.rc != 0 {
				t.Errorf("rc = %d, want 0", warden.rc)
			}
		})
	})
}

// holdEventStream answers an event stream that stays open and carries nothing.
func holdEventStream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	w.(http.Flusher).Flush()
	<-r.Context().Done()
}

// commandFunc stands in for every program the warden runs.
type commandFunc func(argv string) (string, error)

func (f commandFunc) Run(name string, args ...string) (string, error) {
	return f(argvKey(name, args...))
}

func (f commandFunc) RunKeepStdout(name string, args ...string) (string, error) {
	return f(argvKey(name, args...))
}

type servingWarden struct {
	out  *lockedBuffer
	stop func()
	done chan struct{}
	rc   int // set before done closes
}

// startServing runs `ocwarden run` until stop or the end of the test. 🔴 A
// serving warden sweeps the agent home and runs ps, tmux, security and claude: every
// path is under home, HOME of the test process included because the agent home
// falls back to it; ps goes to the cutover recorder and every other program to
// commands.
func startServing(t *testing.T, base, home string, extra map[string]string, commands commandFunc) *servingWarden {
	t.Helper()
	t.Setenv("HOME", home)
	bindCutoverOps(t, newCutoverRec())
	prevNotify, prevRunner := notifyContext, newCmdRunner
	newCmdRunner = func(time.Duration) CmdRunner { return commands }
	ctx, stop := context.WithCancel(context.Background())
	notifyContext = func(_ context.Context, sig ...os.Signal) (context.Context, context.CancelFunc) {
		// launchd and systemd stop a service with SIGTERM.
		if want := []os.Signal{syscall.SIGINT, syscall.SIGTERM}; !reflect.DeepEqual(sig, want) {
			t.Errorf("a serving warden stops on %v, want %v", sig, want)
		}
		return ctx, stop
	}

	env := map[string]string{
		"HOME": home, "OC_NAMESPACE": "serve-test", "OC_BASE": base,
		"OC_AGENT_HOME": filepath.Join(home, "agents"), "OC_AGENT_ENV_FILE": filepath.Join(home, "no-env-file"),
		"OC_AGENT_ENV_INHERIT": "0",
		"OC_CLAUDE_BIN":        stageBinary(t, filepath.Join(home, "bin", "claude"), ""),
		"OC_CODEX_BIN":         stageBinary(t, filepath.Join(home, "bin", "codex"), ""),
	}
	for k, v := range extra {
		env[k] = v
	}
	w := &servingWarden{out: &lockedBuffer{}, stop: stop, done: make(chan struct{})}
	go func() {
		defer close(w.done)
		w.rc = realMain([]string{"run"}, envMap(env), w.out)
	}()
	t.Cleanup(func() {
		stop()
		<-w.done
		notifyContext, newCmdRunner = prevNotify, prevRunner
	})
	return w
}

// execProbeSource is one extra file for the ocwarden package, compiled into a
// NON-TEST binary so it may reach the real exec seam. It runs exactly one
// execRunner call and prints what came back.
const execProbeSource = `package main

import (
	"fmt"
	"os"
	"time"
)

func init() {
	if os.Getenv("OCWARDEN_EXECPROBE") != "1" {
		return
	}
	r := execRunner{timeout: 5 * time.Second}
	run := r.Run
	if os.Args[1] == "keep" {
		run = r.RunKeepStdout
	}
	out, err := run(os.Args[2], os.Args[3:]...)
	fmt.Printf("OUT<<<%s>>>ERR<<<%v>>>", out, err)
	os.Exit(0)
}
`

// buildExecProbe compiles the ocwarden package WITH source added to it and
// returns the binary's path.
//
// A go-test binary is refused before exec.Command runs, so observe the
// production runner through a separate binary with a harmless shell command.
//
// `go build -overlay` adds the file to the real package directory as the compiler
// sees it, so what runs is the shipped source of execRunner, not a copy of it.
func buildExecProbe(t *testing.T, source string) string {
	t.Helper()
	pkg, err := filepath.Abs(".")
	if err != nil {
		t.Fatalf("resolve package dir: %v", err)
	}
	box := t.TempDir()
	src := filepath.Join(box, "execprobe.go")
	if err := os.WriteFile(src, []byte(source), 0o600); err != nil {
		t.Fatalf("write probe source: %v", err)
	}
	overlay := filepath.Join(box, "overlay.json")
	spec, err := json.Marshal(map[string]any{
		"Replace": map[string]string{filepath.Join(pkg, "zz_execprobe_overlay.go"): src},
	})
	if err != nil {
		t.Fatalf("marshal overlay: %v", err)
	}
	if err := os.WriteFile(overlay, spec, 0o600); err != nil {
		t.Fatalf("write overlay: %v", err)
	}
	bin := filepath.Join(box, "execprobe")
	build := exec.Command("go", "build", "-overlay="+overlay, "-o", bin, ".")
	build.Dir = pkg
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the non-test probe binary: %v\n%s", err, out)
	}
	return bin
}

func TestExecRunnerFailureOutput(t *testing.T) {
	probe := buildExecProbe(t, execProbeSource)
	const answer = "example command failure"
	ask := func(t *testing.T, mode string) string {
		t.Helper()
		cmd := exec.Command(probe, mode, "/bin/sh", "-c",
			`printf %s `+"'"+answer+"'"+` >&2; exit 1`)
		cmd.Env = append(os.Environ(), "OCWARDEN_EXECPROBE=1")
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("run the probe (%s): %v", mode, err)
		}
		return string(out)
	}

	t.Run("under a non-zero exit, the stdout-keeping seam returns stdout and keeps it out of the error", func(t *testing.T) {
		cmd := exec.Command(probe, "keep", "/bin/sh", "-c",
			`printf '{"loggedIn":false,"email":"eva@example.com"}'; printf %s '`+answer+`' >&2; exit 1`)
		cmd.Env = append(os.Environ(), "OCWARDEN_EXECPROBE=1")
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("run the probe: %v", err)
		}
		want := `OUT<<<{"loggedIn":false,"email":"eva@example.com"}>>>ERR<<<exit status 1: ` + answer + `>>>`
		if string(out) != want {
			t.Errorf("RunKeepStdout gave %s, want %s", out, want)
		}
	})

	t.Run("the plain seam still drops that same answer", func(t *testing.T) {
		got := ask(t, "plain")
		if !strings.Contains(got, "OUT<<<>>>") {
			t.Errorf("Run gave %s, want an empty output — every other caller in the binary classifies the error and must keep that behaviour", got)
		}
		if !strings.Contains(got, answer) {
			t.Errorf("Run gave %s, want the stderr folded into the error text", got)
		}
	})

	t.Run("a descriptor the runner holds without close-on-exec does not reach the command", func(t *testing.T) {
		fd := openInheritableDescriptor(t)
		n := strconv.Itoa(fd)
		check := "if [ -e /dev/fd/" + n + " ]; then printf open; else printf closed; fi"
		if got := descriptorsSeenByChild(t, fd); got != n+"=open\n" {
			t.Fatalf("the probe itself would not inherit fd %d (%q), so this case proves nothing", fd, got)
		}
		cmd := exec.Command(probe, "plain", "/bin/sh", "-c", check)
		cmd.Env = append(os.Environ(), "OCWARDEN_EXECPROBE=1")
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("run the probe: %v", err)
		}
		if want := "OUT<<<closed>>>ERR<<<<nil>>>>"; string(out) != want {
			t.Errorf("Run gave %s, want %s", out, want)
		}
	})

	t.Run("under a background grandchild holding stdout open, the seam returns within the wait delay", func(t *testing.T) {
		cmd := exec.Command(probe, "plain", "/bin/sh", "-c", `sleep 30 & printf started`)
		cmd.Env = append(os.Environ(), "OCWARDEN_EXECPROBE=1")
		var out bytes.Buffer
		cmd.Stdout = &out
		if err := cmd.Start(); err != nil {
			t.Fatalf("start the probe: %v", err)
		}
		done := make(chan error, 1)
		start := time.Now()
		go func() { done <- cmd.Wait() }()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("run the probe: %v", err)
			}
		case <-time.After(15 * time.Second):
			_ = cmd.Process.Kill()
			<-done
			t.Fatalf("the seam was still blocked after 15s — a leftover grandchild would stall the heartbeat")
		}
		if elapsed := time.Since(start); elapsed >= 5*time.Second {
			t.Errorf("the seam returned after %s, want under 5s", elapsed)
		}
		want := "OUT<<<>>>ERR<<<exec: WaitDelay expired before I/O complete>>>"
		if out.String() != want {
			t.Errorf("Run gave %s, want %s", out.String(), want)
		}
	})
}

const mainTestPlatform = runtime.GOOS + "/" + runtime.GOARCH
