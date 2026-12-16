package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func fakeJWT(sub string, iat int64) string {
	payload, _ := json.Marshal(map[string]any{"sub": sub, "iat": iat})
	return "eyJhbGciOiJIUzI1NiJ9." + base64.RawURLEncoding.EncodeToString(payload) + ".sig"
}

func TestWardenRecoversItsOwnCredentialAfterA401WithBackoff(t *testing.T) {
	stale := fakeJWT("m-1", 100)
	fresh := fakeJWT("m-1", 200)
	member := fakeJWT("a-1", 100)
	rotated := fakeJWT("m-1", 300) // what the station accepts after a second rotation
	var accepted atomic.Value
	accepted.Store(fresh)
	var issued atomic.Int32
	var seenBodies []string
	var mu sync.Mutex
	station := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == channelMachineCredentialPath {
			if r.Header.Get("Authorization") != "" {
				t.Errorf("the issue request must carry no bearer, got %q", r.Header.Get("Authorization"))
			}
			if issued.Add(1) < 3 {
				http.Error(w, `{"error":{"message":"busy"}}`, http.StatusServiceUnavailable)
				return
			}
			fmt.Fprintf(w, `{"token":%q,"expires_in":2592000,"machine_id":"m-1"}`, accepted.Load())
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+accepted.Load().(string) {
			// On a fresh connection net/http cannot quietly repeat the retry.
			w.Header().Set("Connection", "close")
			http.Error(w, `{"error":{"message":"invalid token"}}`, http.StatusUnauthorized)
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		seenBodies = append(seenBodies, string(b))
		mu.Unlock()
		w.Write([]byte("ok"))
	}))
	t.Cleanup(station.Close)

	var slept []time.Duration
	var persisted []string
	swap := &wardenCredSwap{
		stale: stale,
		issue: func(ctx context.Context) (string, error) {
			return issueChannelCredential(ctx, station.Client(), station.URL, channelMachineCredentialPath, nil)
		},
		persist: func(tok string) error { persisted = append(persisted, tok); return nil },
		logf:    t.Logf,
		sleep:   func(d time.Duration) { slept = append(slept, d) },
		now:     time.Now,
	}
	client := &http.Client{Transport: swap.wrap(http.DefaultTransport)}
	post := func(token, body string) (int, string) {
		req, _ := http.NewRequest("POST", station.URL+"/api/warden/heartbeat", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	if code, body := post(stale, `{"n":1}`); code != 200 || body != "ok" {
		t.Fatalf("first request after the rotation: want 200 ok (recovered and replayed), got %d %s", code, body)
	}
	if issued.Load() != 3 {
		t.Errorf("issue attempts: want 3 (two 503s then success), got %d", issued.Load())
	}
	if fmt.Sprint(slept) != "[1s 2s]" {
		t.Errorf("backoff between attempts: want [1s 2s], got %v", slept)
	}
	if len(persisted) != 1 || persisted[0] != fresh {
		t.Errorf("persisted: want the fresh credential once, got %v", persisted)
	}
	// Later requests built with the old token are swapped without a new issue.
	if code, _ := post(stale, `{"n":2}`); code != 200 {
		t.Errorf("second request with the captured old token: want 200, got %d", code)
	}
	if issued.Load() != 3 {
		t.Errorf("a recovered credential must be reused, got %d issue calls", issued.Load())
	}
	mu.Lock()
	if fmt.Sprint(seenBodies) != `[{"n":1} {"n":2}]` {
		t.Errorf("bodies the station saw: %v", seenBodies)
	}
	mu.Unlock()
	once, _ := http.NewRequest("POST", station.URL+"/api/warden/heartbeat", io.NopCloser(strings.NewReader(`{"n":3}`)))
	once.Header.Set("Authorization", "Bearer "+stale)
	resp, err := client.Do(once)
	if err != nil {
		t.Fatalf("old token with a body that cannot be replayed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Errorf("old token with a body that cannot be replayed: want 200, got %d", resp.StatusCode)
	}
	mu.Lock()
	if fmt.Sprint(seenBodies) != `[{"n":1} {"n":2} {"n":3}]` {
		t.Errorf("bodies the station saw after the body that cannot be replayed: %v", seenBodies)
	}
	mu.Unlock()
	accepted.Store(rotated)
	if code, _ := post(stale, `{"n":4}`); code != 200 {
		t.Errorf("after a second rotation: want 200 (recovered and replayed), got %d", code)
	}
	mu.Lock()
	if fmt.Sprint(seenBodies) != `[{"n":1} {"n":2} {"n":3} {"n":4}]` {
		t.Errorf("bodies the station saw after the second rotation: %v", seenBodies)
	}
	mu.Unlock()
	if issued.Load() != 4 {
		t.Errorf("issue calls after the second rotation: want 4, got %d", issued.Load())
	}
	// Someone else's credential is never touched and never triggers recovery.
	if code, _ := post(member, `{}`); code != http.StatusUnauthorized {
		t.Errorf("a member token through the warden's transport: want the station's 401, got %d", code)
	}
	if issued.Load() != 4 {
		t.Errorf("a member's 401 must not trigger the warden's recovery, got %d issue calls", issued.Load())
	}
}

func TestWardenRecoveryIsBoundedAndCoolsDown(t *testing.T) {
	stale := fakeJWT("m-1", 100)
	var issued atomic.Int32
	station := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == channelMachineCredentialPath {
			issued.Add(1)
			http.Error(w, `{"error":{"message":"conflict"}}`, http.StatusForbidden)
			return
		}
		http.Error(w, "invalid token", http.StatusUnauthorized)
	}))
	t.Cleanup(station.Close)
	var slept []time.Duration
	now := time.Unix(1000, 0)
	swap := &wardenCredSwap{
		stale: stale,
		issue: func(ctx context.Context) (string, error) {
			return issueChannelCredential(ctx, station.Client(), station.URL, channelMachineCredentialPath, nil)
		},
		persist: func(string) error { t.Fatal("nothing to persist"); return nil },
		logf:    t.Logf,
		sleep:   func(d time.Duration) { slept = append(slept, d) },
		now:     func() time.Time { return now },
	}
	client := &http.Client{Transport: swap.wrap(http.DefaultTransport)}
	get := func() int {
		req, _ := http.NewRequest("GET", station.URL+"/api/events", nil)
		req.Header.Set("Authorization", "Bearer "+stale)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if code := get(); code != http.StatusUnauthorized {
		t.Fatalf("unrecoverable: want the original 401, got %d", code)
	}
	if issued.Load() != 5 || fmt.Sprint(slept) != "[1s 2s 4s 8s]" {
		t.Fatalf("want 5 attempts with backoff [1s 2s 4s 8s], got %d %v", issued.Load(), slept)
	}
	now = now.Add(credRecoverCooldown - time.Second)
	get()
	if issued.Load() != 5 {
		t.Errorf("inside the cooldown no new attempt, got %d", issued.Load())
	}
	now = now.Add(2 * time.Second)
	get()
	if issued.Load() != 10 {
		t.Errorf("after the cooldown a new round of 5, got %d", issued.Load())
	}
}

func TestLocalEntryRefreshesARunningMembersCredentialThroughTheChannel(t *testing.T) {
	stale := fakeJWT("a-1", 100)
	fresh := fakeJWT("a-1", 300)
	rotated := fakeJWT("a-1", 500) // what the station accepts after a second rotation
	later := fakeJWT("a-1", 400)   // a member started after the rotation
	wardenTok := fakeJWT("m-1", 100)
	var accepted atomic.Value
	accepted.Store(fresh)
	var issued atomic.Int32
	var mu sync.Mutex
	var seen, uploads []string
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == channelMemberCredentialPath {
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if r.Header.Get("Authorization") != "" || r.TLS == nil || body["member_id"] != "a-1" {
				http.Error(w, "bad issue request", http.StatusBadRequest)
				return
			}
			issued.Add(1)
			fmt.Fprintf(w, `{"token":%q,"expires_in":3600,"member_id":"a-1"}`, accepted.Load())
			return
		}
		auth := r.Header.Get("Authorization")
		if auth != "Bearer "+accepted.Load().(string) && auth != "Bearer "+later {
			http.Error(w, "invalid token", http.StatusUnauthorized)
			return
		}
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		if r.URL.Path == "/api/chat/attachments" {
			uploads = append(uploads, string(b))
		} else {
			seen = append(seen, strings.TrimPrefix(auth, "Bearer ")+" "+string(b))
		}
		mu.Unlock()
		w.Write([]byte("ok"))
	}))
	home := t.TempDir()
	writeMemberTokenOnRecord(t, home, "a-1", stale)
	e := joinedEntryAt(t, station, station, t.TempDir(), home)
	e.wardenSub = "m-1"

	send := func(path, token, body string) int {
		req, _ := http.NewRequest("POST", e.base()+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set(localSecretHeader, e.secret)
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	call := func(token, body string) int { return send("/api/mcp", token, body) }
	if code := call(stale, `{"id":1}`); code != 200 {
		t.Fatalf("running member's first request after the rotation: want 200 (refreshed and replayed), got %d", code)
	}
	if code := call(stale, `{"id":2}`); code != 200 {
		t.Fatalf("second request: want 200, got %d", code)
	}
	if issued.Load() != 1 {
		t.Errorf("one refresh per refused token, got %d", issued.Load())
	}
	upload := strings.Repeat("0123456789abcdef", 5<<16) // 5 MiB
	if code := send("/api/chat/attachments", stale, upload); code != 200 {
		t.Errorf("5 MiB upload with the old token: want 200, got %d", code)
	}
	mu.Lock()
	if len(uploads) != 1 || uploads[0] != upload {
		t.Errorf("uploads the station accepted: want the 5 MiB body once and unchanged, got %d upload(s)", len(uploads))
	}
	mu.Unlock()
	if code := call(later, `{"id":3}`); code != 200 {
		t.Fatalf("member started later with a good token: want 200, got %d", code)
	}
	// The warden's own identity is never refreshed through the member path.
	if code := call(wardenTok, `{"id":4}`); code != http.StatusUnauthorized {
		t.Errorf("warden-subject token through the entry: want the station's 401, got %d", code)
	}
	if issued.Load() != 1 {
		t.Errorf("good token and warden token must not trigger a refresh, got %d", issued.Load())
	}
	accepted.Store(rotated)
	if code := send("/api/chat/attachments", stale, upload); code != http.StatusUnauthorized {
		t.Errorf("5 MiB upload as the first request after a second rotation: want the station's 401, got %d", code)
	}
	if code := send("/api/chat/attachments", stale, upload); code != 200 {
		t.Errorf("the same upload sent again: want 200, got %d", code)
	}
	if issued.Load() != 2 {
		t.Errorf("refreshes after the second rotation: want 2, got %d", issued.Load())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(uploads) != 2 || uploads[1] != upload {
		t.Errorf("uploads the station accepted after the second rotation: want 2 with the body unchanged, got %d", len(uploads))
	}
	want := fmt.Sprint([]string{fresh + ` {"id":1}`, fresh + ` {"id":2}`, later + ` {"id":3}`})
	if fmt.Sprint(seen) != want {
		t.Errorf("what the station accepted:\n got %v\nwant %v", seen, want)
	}
	if station.direct.Load() != 0 {
		t.Errorf("%d request(s) took the direct path", station.direct.Load())
	}
}

func writeMemberTokenOnRecord(t *testing.T, home, memberID, token string) {
	t.Helper()
	dir := agentWorkdir(home, memberID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".oc-token"), []byte(token), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestLocalEntrySwapsOnlyCredentialsItDeliveredAndRemembersThemAcrossARestart(t *testing.T) {
	staleA, freshA := fakeJWT("a-1", 100), fakeJWT("a-1", 300)
	staleAdmin := fakeJWT("admin-1", 100)
	forged := fakeJWT("admin-1", 999) // a member's guess at the admin's identity
	var mu sync.Mutex
	var issuedFor []string
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == channelMemberCredentialPath {
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			issuedFor = append(issuedFor, body["member_id"])
			mu.Unlock()
			if body["member_id"] != "a-1" {
				http.Error(w, "unexpected issue", http.StatusTeapot)
				return
			}
			fmt.Fprintf(w, `{"token":%q,"expires_in":3600,"member_id":"a-1"}`, freshA)
			return
		}
		auth := r.Header.Get("Authorization")
		if auth != "Bearer "+freshA {
			http.Error(w, "invalid token", http.StatusUnauthorized)
			return
		}
		w.Write([]byte("as a-1"))
	}))
	home, dir := t.TempDir(), t.TempDir()
	writeMemberTokenOnRecord(t, home, "a-1", staleA)
	writeMemberTokenOnRecord(t, home, "admin-1", staleAdmin)

	call := func(e *localEntry, token string) (int, string) {
		req, _ := http.NewRequest("POST", e.base()+"/api/mcp", strings.NewReader(`{"id":1}`))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set(localSecretHeader, e.secret)
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	issued := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), issuedFor...)
	}

	e := joinedEntryAt(t, station, station, dir, home)
	e.wardenSub = "m-1"
	if code, body := call(e, forged); code != http.StatusUnauthorized || !strings.Contains(body, "invalid token") {
		t.Errorf("forged-sub token: want the station's 401 passed through, got %d %q", code, body)
	}
	if got := issued(); len(got) != 0 {
		t.Fatalf("forged-sub token must not fetch a credential, fetched for %v", got)
	}
	if code, body := call(e, staleA); code != 200 || body != "as a-1" {
		t.Fatalf("genuine stale token of a-1: want 200 as a-1, got %d %q", code, body)
	}
	if got := fmt.Sprint(issued()); got != "[a-1]" {
		t.Errorf("credentials fetched: got %s, want [a-1]", got)
	}

	// A warden restart (self-update exec) loses memory; the record on disk remains.
	e.close()
	e2 := joinedEntryAt(t, station, station, dir, home)
	e2.wardenSub = "m-1"
	if code, body := call(e2, staleA); code != 200 || body != "as a-1" {
		t.Fatalf("after a restart the genuine stale token: want 200 as a-1, got %d %q", code, body)
	}
	if code, _ := call(e2, forged); code != http.StatusUnauthorized {
		t.Errorf("after a restart the forged token: want 401, got %d", code)
	}
	if got := fmt.Sprint(issued()); got != "[a-1 a-1]" {
		t.Errorf("credentials fetched after restart: got %s, want [a-1 a-1]", got)
	}
}

func TestMemberTokenOnRecordRefusesPathLikeIDs(t *testing.T) {
	home := t.TempDir()
	writeMemberTokenOnRecord(t, home, "a-1", "tok")
	read := memberTokenOnRecord(home)
	if string(read("a-1")) != "tok" {
		t.Errorf("own member: got %q", read("a-1"))
	}
	for _, id := range []string{"", ".", "..", "../a-1", "x/../a-1", `x\a-1`} {
		if got := read(id); got != nil {
			t.Errorf("%q: want nothing, got %q", id, got)
		}
	}
}
