package main

// channel_recover.go — getting back on our feet after the station rotated its
// signing key (enforce mode ON kills every credential issued before it).
//
// The station issues fresh credentials to a joined machine on the strength of
// its channel key alone (POST /api/channel/machine-credential and
// /api/channel/member-credential). Both swaps below work at the HTTP
// transport, so none of the many places that captured the old token string
// (stream, heartbeat, receipts, renewal, self-update; and each member's own
// process) has to learn about it.

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	channelMachineCredentialPath = "/api/channel/machine-credential"
	channelMemberCredentialPath  = "/api/channel/member-credential"

	credRecoverAttempts     = 5
	credRecoverBackoffStart = time.Second
	credRecoverBackoffMax   = 8 * time.Second
	// After a full round of attempts failed, 401s pass through untouched for
	// this long: a station that refuses us must not be hammered by every
	// caller's retry loop.
	credRecoverCooldown = 30 * time.Second
	// Per member: one failed issue is not retried for this long.
	memberCredRetryAfter = 5 * time.Second

	credIssueTimeout = 20 * time.Second
	// Bodies above this are forwarded but not replayed after a refresh.
	replayBodyLimit = 1 << 20

	authRefusalHeader = "X-OC-Auth-Refusal"
)

func bearerOf(r *http.Request) string {
	tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	return strings.TrimSpace(tok)
}

func withBearer(r *http.Request, token string) (*http.Request, error) {
	out := r.Clone(r.Context())
	out.Header.Set("Authorization", "Bearer "+token)
	if r.Body != nil && r.Body != http.NoBody {
		if r.GetBody == nil {
			return nil, fmt.Errorf("body not replayable")
		}
		b, err := r.GetBody()
		if err != nil {
			return nil, err
		}
		out.Body = b
	}
	return out, nil
}

func replayable(r *http.Request) bool {
	return r.Body == nil || r.Body == http.NoBody || r.GetBody != nil
}

// tokenRefused is a plain "this credential does not verify". A named refusal
// (superseded session) is a different fact and is left to its reader.
func tokenRefused(resp *http.Response) bool {
	return resp.StatusCode == http.StatusUnauthorized && resp.Header.Get(authRefusalHeader) == ""
}

func discard(resp *http.Response) {
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	resp.Body.Close()
}

// issueChannelCredential posts with no Authorization: the channel key is the
// credential. client must be routed through the channel and never direct.
func issueChannelCredential(ctx context.Context, client *http.Client, base, path string, body any) (string, error) {
	var rdr io.Reader = http.NoBody
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		rdr = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+path, rdr)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("POST %s: HTTP %d %s", path, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || strings.TrimSpace(out.Token) == "" {
		return "", fmt.Errorf("POST %s: answered 200 without a token", path)
	}
	return strings.TrimSpace(out.Token), nil
}

// wardenCredSwap replaces this process's own credential once the station
// stops accepting it. Only requests carrying exactly that credential are
// touched, so a member's token can never be swapped for the warden's.
type wardenCredSwap struct {
	stale   string
	issue   func(ctx context.Context) (string, error)
	persist func(token string) error
	logf    func(string, ...any)
	sleep   func(time.Duration)
	now     func() time.Time

	// flight serialises recover; mu guards the fields and is never held across
	// a network call, so requests do not queue behind a slow recovery.
	flight   sync.Mutex
	mu       sync.Mutex
	cur      string
	failedAt time.Time
}

func (s *wardenCredSwap) current() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cur
}

// recover returns a credential that differs from used, issuing one when
// nobody else has since used was refused.
func (s *wardenCredSwap) recover(used string) (string, bool) {
	s.flight.Lock()
	defer s.flight.Unlock()
	s.mu.Lock()
	cur, failedAt := s.cur, s.failedAt
	s.mu.Unlock()
	if cur != "" && cur != used {
		return cur, true
	}
	if !failedAt.IsZero() && s.now().Sub(failedAt) < credRecoverCooldown {
		return "", false
	}
	want := jwtSub(s.stale)
	backoff := credRecoverBackoffStart
	var lastErr error
	for attempt := 1; attempt <= credRecoverAttempts; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), credIssueTimeout)
		fresh, err := s.issue(ctx)
		cancel()
		if err == nil && (want == "" || jwtSub(fresh) != want) {
			err = fmt.Errorf("the station answered a credential for %q, expected %q", jwtSub(fresh), want)
		}
		if err == nil {
			s.mu.Lock()
			s.cur, s.failedAt = fresh, time.Time{}
			s.mu.Unlock()
			if perr := s.persist(fresh); perr != nil {
				s.logf("[ocwarden] channel: fresh machine credential obtained but NOT saved (%v); "+
					"using it in memory, a restart falls back to the old one", perr)
			} else {
				s.logf("[ocwarden] channel: the station stopped accepting this machine's credential; " +
					"obtained a fresh one through the encrypted channel and saved it")
			}
			return fresh, true
		}
		lastErr = err
		if attempt < credRecoverAttempts {
			s.sleep(backoff)
			if backoff *= 2; backoff > credRecoverBackoffMax {
				backoff = credRecoverBackoffMax
			}
		}
	}
	s.mu.Lock()
	s.failedAt = s.now()
	s.mu.Unlock()
	s.logf("[ocwarden] channel: could not obtain a fresh machine credential after %d attempts (%v); "+
		"trying again on the next refused request after %s", credRecoverAttempts, lastErr, credRecoverCooldown)
	return "", false
}

func (s *wardenCredSwap) wrap(next http.RoundTripper) http.RoundTripper {
	return wardenSwapRT{s: s, next: next}
}

type wardenSwapRT struct {
	s    *wardenCredSwap
	next http.RoundTripper
}

func (t wardenSwapRT) RoundTrip(req *http.Request) (*http.Response, error) {
	used := bearerOf(req)
	cur := t.s.current()
	if used == "" || (used != t.s.stale && used != cur) {
		return t.next.RoundTrip(req)
	}
	out := req
	if cur != "" && used == t.s.stale {
		r, err := withBearer(req, cur)
		if err != nil {
			return nil, err
		}
		out, used = r, cur
	}
	resp, err := t.next.RoundTrip(out)
	if err != nil || !tokenRefused(resp) || !replayable(req) {
		return resp, err
	}
	fresh, ok := t.s.recover(used)
	if !ok {
		return resp, nil
	}
	retry, rerr := withBearer(req, fresh)
	if rerr != nil {
		return resp, nil
	}
	discard(resp)
	return t.next.RoundTrip(retry)
}

// memberCredSwap keeps members that were already running when the station
// rotated its key: each refused member token is mapped to a fresh one for the
// same member. Keyed by the refused token, not the member, so a member started
// later with a good token from its start command is never touched.
//
// The refused token's sub is unverified, so it is only trusted when the token
// is byte-for-byte the credential this warden handed that member at start
// (its token file, which also survives a warden restart).
type memberCredSwap struct {
	wardenSub func() string
	onRecord  func(memberID string) []byte
	issue     func(ctx context.Context, memberID string) (string, error)
	logf      func(string, ...any)
	now       func() time.Time

	mu       sync.Mutex
	fresh    map[string]string
	failedAt map[string]time.Time
	inflight map[string]*sync.Mutex
}

func newMemberCredSwap(wardenSub func() string, onRecord func(string) []byte, issue func(context.Context, string) (string, error), logf func(string, ...any)) *memberCredSwap {
	return &memberCredSwap{wardenSub: wardenSub, onRecord: onRecord, issue: issue, logf: logf, now: time.Now,
		fresh: map[string]string{}, failedAt: map[string]time.Time{}, inflight: map[string]*sync.Mutex{}}
}

// memberTokenOnRecord reads the credential spawn wrote for memberID.
func memberTokenOnRecord(agentHome string) func(string) []byte {
	return func(memberID string) []byte {
		if agentHome == "" || memberID == "" || memberID == "." || memberID == ".." || strings.ContainsAny(memberID, "/\\\x00") {
			return nil
		}
		b, err := os.ReadFile(filepath.Join(agentWorkdir(agentHome, memberID), ".oc-token"))
		if err != nil {
			return nil
		}
		return bytes.TrimSpace(b)
	}
}

func (s *memberCredSwap) delivered(memberID, token string) bool {
	if s.onRecord == nil {
		return false
	}
	rec := s.onRecord(memberID)
	return len(rec) > 0 && subtle.ConstantTimeCompare(rec, []byte(token)) == 1
}

func (s *memberCredSwap) lookup(stale string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fresh[stale]
}

func (s *memberCredSwap) obtain(stale, used, memberID string) (string, bool) {
	s.mu.Lock()
	gate := s.inflight[memberID]
	if gate == nil {
		gate = &sync.Mutex{}
		s.inflight[memberID] = gate
	}
	s.mu.Unlock()
	gate.Lock()
	defer gate.Unlock()

	s.mu.Lock()
	if f := s.fresh[stale]; f != "" && f != used {
		s.mu.Unlock()
		return f, true
	}
	if at, ok := s.failedAt[memberID]; ok && s.now().Sub(at) < memberCredRetryAfter {
		s.mu.Unlock()
		return "", false
	}
	s.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), credIssueTimeout)
	f, err := s.issue(ctx, memberID)
	cancel()
	if err == nil && jwtSub(f) != memberID {
		err = fmt.Errorf("the station answered a credential for %q", jwtSub(f))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.failedAt[memberID] = s.now()
		s.logf("[ocwarden] local entry: %s's credential was refused and no fresh one could be obtained: %v", memberID, err)
		return "", false
	}
	delete(s.failedAt, memberID)
	s.fresh[stale] = f
	s.logf("[ocwarden] local entry: %s's credential was refused; obtained a fresh one through the encrypted channel", memberID)
	return f, true
}

func (s *memberCredSwap) wrap(next http.RoundTripper) http.RoundTripper {
	return memberSwapRT{s: s, next: next}
}

type memberSwapRT struct {
	s    *memberCredSwap
	next http.RoundTripper
}

func (t memberSwapRT) RoundTrip(req *http.Request) (*http.Response, error) {
	stale := bearerOf(req)
	if stale == "" {
		return t.next.RoundTrip(req)
	}
	out, used := req, stale
	if f := t.s.lookup(stale); f != "" {
		r, err := withBearer(req, f)
		if err != nil {
			return nil, err
		}
		out, used = r, f
	}
	resp, err := t.next.RoundTrip(out)
	if err != nil || !tokenRefused(resp) {
		return resp, err
	}
	sub := jwtSub(stale)
	if sub == "" || sub == t.s.wardenSub() || !t.s.delivered(sub, stale) {
		return resp, nil
	}
	fresh, ok := t.s.obtain(stale, used, sub)
	if !ok || !replayable(req) {
		// A stream (the event stream) fails once; the member's client
		// reconnects and the next attempt carries the fresh credential.
		return resp, nil
	}
	retry, rerr := withBearer(req, fresh)
	if rerr != nil {
		return resp, nil
	}
	discard(resp)
	return t.next.RoundTrip(retry)
}

// bufferForReplay makes a small request body re-readable so a refused request
// can be sent again with a fresh credential.
func bufferForReplay(r *http.Request) error {
	if r.Body == nil || r.Body == http.NoBody || r.ContentLength <= 0 || r.ContentLength > replayBodyLimit {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, replayBodyLimit+1))
	r.Body.Close()
	if err != nil {
		return err
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	r.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(raw)), nil }
	return nil
}
