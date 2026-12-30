// Skeleton generated from server/ocserverd/server.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type serverTestKeepAliveConn struct {
	net.Conn
	config net.KeepAliveConfig
	err    error
}

func (c *serverTestKeepAliveConn) SetKeepAliveConfig(config net.KeepAliveConfig) error {
	c.config = config
	return c.err
}

type serverTestListener struct {
	net.Listener
	conn  net.Conn
	err   error
	calls int
}

func (l *serverTestListener) Accept() (net.Conn, error) {
	l.calls++
	if l.err != nil {
		return nil, l.err
	}
	return l.conn, nil
}

func TestGitSHA(t *testing.T) {
	old := buildSHA
	t.Cleanup(func() { buildSHA = old })

	t.Run("a stamped build sha is returned verbatim", func(t *testing.T) {
		buildSHA = "release-sha-125"
		if got := gitSHA(); got != "release-sha-125" {
			t.Fatalf("gitSHA() = %q, want %q", got, "release-sha-125")
		}
	})

	t.Run("an unstamped checkout returns its measured short sha", func(t *testing.T) {
		buildSHA = ""
		want, err := gitOutput("rev-parse", "--short", "HEAD")
		if err != nil {
			t.Fatalf("gitOutput: %v", err)
		}
		if got := gitSHA(); got != want {
			t.Fatalf("gitSHA() = %q, want the checkout's measured sha %q", got, want)
		}
	})

	t.Run("an unavailable checkout returns unknown", func(t *testing.T) {
		buildSHA = ""
		t.Setenv("PATH", t.TempDir())
		if got := gitSHA(); got != "unknown" {
			t.Fatalf("gitSHA() = %q, want %q", got, "unknown")
		}
	})
}

func TestGitTime(t *testing.T) {
	old := buildTime
	t.Cleanup(func() { buildTime = old })

	t.Run("a stamped build time is returned verbatim", func(t *testing.T) {
		buildTime = "2026-09-08T12:34:56+08:00"
		if got := gitTime(); got != "2026-09-08T12:34:56+08:00" {
			t.Fatalf("gitTime() = %q, want the stamped value", got)
		}
	})

	t.Run("an unstamped checkout returns its measured commit time", func(t *testing.T) {
		buildTime = ""
		want, err := gitOutput("log", "-1", "--format=%cI", "HEAD")
		if err != nil {
			t.Fatalf("gitOutput: %v", err)
		}
		if got := gitTime(); got != want {
			t.Fatalf("gitTime() = %q, want the checkout's measured time %q", got, want)
		}
	})

	t.Run("an unavailable checkout returns an empty time", func(t *testing.T) {
		buildTime = ""
		t.Setenv("PATH", t.TempDir())
		if got := gitTime(); got != "" {
			t.Fatalf("gitTime() = %q, want an empty value", got)
		}
	})
}

func TestGitOutput(t *testing.T) {
	t.Run("successful git output is trimmed", func(t *testing.T) {
		got, err := gitOutput("rev-parse", "--short", "HEAD")
		if err != nil {
			t.Fatalf("gitOutput: %v", err)
		}
		if got == "" || got != strings.TrimSpace(got) {
			t.Fatalf("gitOutput() = %q, want non-empty trimmed output", got)
		}
	})

	t.Run("a git failure returns its empty output and error", func(t *testing.T) {
		t.Setenv("PATH", t.TempDir())
		got, err := gitOutput("rev-parse", "--short", "HEAD")
		if got != "" {
			t.Fatalf("gitOutput output = %q, want empty output", got)
		}
		if err == nil {
			t.Fatal("gitOutput error = nil, want the git failure")
		}
	})
}

func TestWriteJSON(t *testing.T) {
	t.Run("a serialisable body is written as the JSON answer", func(t *testing.T) {
		rec := httptest.NewRecorder()

		writeJSON(rec, 201, map[string]string{"status": "restarting"})

		if rec.Code != 201 {
			t.Fatalf("want 201, got %d", rec.Code)
		}
		if got := rec.Body.String(); got != `{"status":"restarting"}` {
			t.Fatalf("body: %q", got)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("content-type: %q", got)
		}
	})

	t.Run("a body JSON cannot carry answers 500 in plain text", func(t *testing.T) {
		rec := httptest.NewRecorder()

		writeJSON(rec, 200, make(chan int))

		if rec.Code != 500 {
			t.Fatalf("want 500, got %d", rec.Code)
		}
		if got := rec.Body.String(); got != "internal server error\n" {
			t.Fatalf("body: %q", got)
		}
		if got := rec.Header().Get("Content-Type"); got != "text/plain; charset=utf-8" {
			t.Fatalf("content-type: %q", got)
		}
	})
}

func TestErrorCodeForStatus(t *testing.T) {
	for _, tc := range []struct {
		status int
		want   string
	}{
		{400, "validation_error"},
		{401, "unauthorized"},
		{403, "forbidden"},
		{404, "not_found"},
		{405, "method_not_allowed"},
		{409, "conflict"},
		{422, "validation_error"},
		{503, "service_unavailable"},
		{500, "internal_error"},
		{502, "internal_error"},
		{599, "internal_error"},
		{402, "client_error"},
		{410, "client_error"},
		{429, "client_error"},
		{499, "client_error"},
		{302, "client_error"},
		{418, "client_error"},
		{600, "internal_error"},
	} {
		t.Run(strconv.Itoa(tc.status), func(t *testing.T) {
			if got := errorCodeForStatus(tc.status); got != tc.want {
				t.Fatalf("errorCodeForStatus(%d) = %q, want %q", tc.status, got, tc.want)
			}
		})
	}
}

func TestWriteError(t *testing.T) {
	rec := httptest.NewRecorder()

	writeError(rec, http.StatusUnprocessableEntity, "the title is required")

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnprocessableEntity)
	}
	if got := rec.Body.String(); got != `{"error":{"code":"validation_error","message":"the title is required"}}` {
		t.Fatalf("body = %q", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Fatalf("content-type = %q", got)
	}
}

func TestClaimsFromContext(t *testing.T) {
	want := map[string]any{"sub": "kip", "scope": "agent"}
	ctx := context.WithValue(context.Background(), claimsContextKey, want)
	got := claimsFromContext(ctx)
	if got == nil || len(got) != len(want) || got["sub"] != "kip" || got["scope"] != "agent" {
		t.Fatalf("claimsFromContext() = %#v, want %#v", got, want)
	}

	t.Run("an absent claim value is nil", func(t *testing.T) {
		if got := claimsFromContext(context.Background()); got != nil {
			t.Fatalf("claimsFromContext() = %#v, want nil", got)
		}
	})

	t.Run("a non-map claim value is nil", func(t *testing.T) {
		ctx := context.WithValue(context.Background(), claimsContextKey, "not-claims")
		if got := claimsFromContext(ctx); got != nil {
			t.Fatalf("claimsFromContext() = %#v, want nil", got)
		}
	})
}

func TestVerifyingKeyFromContext(t *testing.T) {
	ctx := context.WithValue(context.Background(), verifyingKeyContextKey, "k-legacy")
	if got := verifyingKeyFromContext(ctx); got != "k-legacy" {
		t.Fatalf("verifyingKeyFromContext() = %q, want %q", got, "k-legacy")
	}

	t.Run("an absent key is empty", func(t *testing.T) {
		if got := verifyingKeyFromContext(context.Background()); got != "" {
			t.Fatalf("verifyingKeyFromContext() = %q, want empty", got)
		}
	})

	t.Run("a non-string key is empty", func(t *testing.T) {
		ctx := context.WithValue(context.Background(), verifyingKeyContextKey, 17)
		if got := verifyingKeyFromContext(ctx); got != "" {
			t.Fatalf("verifyingKeyFromContext() = %q, want empty", got)
		}
	})
}

func TestExtractToken(t *testing.T) {
	cases := []struct {
		name   string
		auth   string
		target string
		want   string
	}{
		{name: "bearer header", auth: "Bearer jwt-token", target: "/?token=query-token", want: "jwt-token"},
		{name: "case-insensitive bearer with padding", auth: "bEaReR   padded-token", target: "/", want: "padded-token"},
		{name: "bare authorization value", auth: "raw-token", target: "/", want: "raw-token"},
		{name: "non-bearer authorization value", auth: "Basic abc", target: "/?token=query-token", want: "Basic abc"},
		{name: "query fallback", target: "/?token=query-token", want: "query-token"},
		{name: "header wins over query", auth: "Bearer header-token", target: "/?token=query-token", want: "header-token"},
		{name: "empty bearer does not fall back", auth: "Bearer ", target: "/?token=query-token", want: "Bearer"},
		{name: "no credentials", target: "/", want: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, tc.target, nil)
			if tc.auth != "" {
				r.Header.Set("Authorization", tc.auth)
			}
			if got := extractToken(r); got != tc.want {
				t.Fatalf("extractToken() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRequireAuth(t *testing.T) {
	api, _, d, owner := newAPITestServer(t)
	agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

	t.Run("a missing key ring is a configured-auth refusal", func(t *testing.T) {
		called := 0
		h := requireAuth(nil, func() int64 { return 0 }, d.GetMember, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called++
		}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		if rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":{"code":"unauthorized","message":"auth not configured"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if called != 0 {
			t.Fatalf("next called %d times, want 0", called)
		}
	})

	t.Run("missing credentials do not reach the handler", func(t *testing.T) {
		called := 0
		h := requireAuth(api.keys, func() int64 { return 0 }, d.GetMember, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called++
		}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		if rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":{"code":"unauthorized","message":"missing credentials"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if called != 0 {
			t.Fatalf("next called %d times, want 0", called)
		}
	})

	t.Run("an invalid token is rejected without reaching the handler", func(t *testing.T) {
		called := 0
		h := requireAuth(api.keys, func() int64 { return 0 }, d.GetMember, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called++
		}))
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Authorization", "Bearer not-a-jwt")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":{"code":"unauthorized","message":"invalid token"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if called != 0 {
			t.Fatalf("next called %d times, want 0", called)
		}
	})

	t.Run("a query token reaches the handler with claims and verifying key", func(t *testing.T) {
		called := 0
		var gotClaims map[string]any
		var gotKey string
		h := requireAuth(api.keys, func() int64 { return 0 }, d.GetMember, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called++
			gotClaims = claimsFromContext(r.Context())
			gotKey = verifyingKeyFromContext(r.Context())
			writeJSON(w, http.StatusOK, map[string]string{"result": "accepted"})
		}))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?token="+agent, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != `{"result":"accepted"}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if called != 1 {
			t.Fatalf("next called %d times, want 1", called)
		}
		if gotClaims == nil || len(gotClaims) != 4 || gotClaims["sub"] != "kip" || gotClaims["scope"] != "agent" {
			t.Fatalf("claims = %#v, want the four-field agent claims for %q", gotClaims, "kip")
		}
		if _, ok := gotClaims["iat"].(float64); !ok {
			t.Fatalf("claims iat = %#v, want a JSON number", gotClaims["iat"])
		}
		if _, ok := gotClaims["exp"].(float64); !ok {
			t.Fatalf("claims exp = %#v, want a JSON number", gotClaims["exp"])
		}
		if gotKey != "k-legacy" {
			t.Fatalf("verifying key = %q, want %q", gotKey, "k-legacy")
		}
	})

	t.Run("a token below the owner floor is rejected", func(t *testing.T) {
		called := 0
		h := requireAuth(api.keys, func() int64 { return time.Now().Unix() + 1 }, d.GetMember, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called++
		}))
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Authorization", "Bearer "+owner)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":{"code":"unauthorized","message":"invalid token"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if called != 0 {
			t.Fatalf("next called %d times, want 0", called)
		}
	})
}

func TestShareSigGate(t *testing.T) {
	cases := []struct {
		name       string
		target     string
		auth       string
		keys       *keyring
		wantStatus int
		wantBody   string
		wantRaw    int
		wantAuthed int
		wantVerify int
	}{
		{name: "valid signature serves raw", target: "/?sig=ok", keys: singleKeyring([]byte("secret")), wantStatus: http.StatusOK, wantBody: `{"route":"raw"}`, wantRaw: 1, wantVerify: 1},
		{name: "invalid signature is unauthorized", target: "/?sig=bad", keys: singleKeyring([]byte("secret")), wantStatus: http.StatusUnauthorized, wantBody: `{"error":{"code":"unauthorized","message":"invalid signature"}}`, wantVerify: 1},
		{name: "no signature follows authed chain", target: "/", keys: singleKeyring([]byte("secret")), wantStatus: http.StatusUnauthorized, wantBody: `{"error":{"code":"unauthorized","message":"authed path"}}`, wantAuthed: 1},
		{name: "bearer takes precedence over valid signature", target: "/?sig=ok", auth: "Bearer any-token", keys: singleKeyring([]byte("secret")), wantStatus: http.StatusUnauthorized, wantBody: `{"error":{"code":"unauthorized","message":"authed path"}}`, wantAuthed: 1},
		{name: "query token takes precedence over valid signature", target: "/?token=any-token&sig=ok", keys: singleKeyring([]byte("secret")), wantStatus: http.StatusUnauthorized, wantBody: `{"error":{"code":"unauthorized","message":"authed path"}}`, wantAuthed: 1},
		{name: "a nil key ring cannot verify a signature", target: "/?sig=ok", keys: nil, wantStatus: http.StatusUnauthorized, wantBody: `{"error":{"code":"unauthorized","message":"invalid signature"}}`, wantVerify: 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rawCalls, authedCalls, verifyCalls := 0, 0, 0
			raw := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				rawCalls++
				writeJSON(w, http.StatusOK, map[string]string{"route": "raw"})
			})
			authed := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				authedCalls++
				writeError(w, http.StatusUnauthorized, "authed path")
			})
			verify := func(keys *keyring, r *http.Request, sig string) bool {
				verifyCalls++
				return sig == "ok"
			}
			h := shareSigGate(tc.keys, verify, raw, authed)
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			if tc.auth != "" {
				req.Header.Set("Authorization", tc.auth)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus || rec.Body.String() != tc.wantBody {
				t.Fatalf("response = %d %q, want %d %q", rec.Code, rec.Body.String(), tc.wantStatus, tc.wantBody)
			}
			if rawCalls != tc.wantRaw || authedCalls != tc.wantAuthed || verifyCalls != tc.wantVerify {
				t.Fatalf("calls raw=%d authed=%d verify=%d, want %d/%d/%d", rawCalls, authedCalls, verifyCalls, tc.wantRaw, tc.wantAuthed, tc.wantVerify)
			}
		})
	}
}

func TestBuildHandler(t *testing.T) {
	api, _, d, owner := newAPITestServer(t)
	agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
	publicCalls, adminCalls := 0, 0
	specs := []RouteSpec{
		Public().route(routeOp{
			Method: http.MethodGet,
			Path:   "/server-test-public",
			Handler: func(w http.ResponseWriter, r *http.Request) {
				publicCalls++
				writeJSON(w, http.StatusOK, map[string]string{"route": "public"})
			},
		}),
		Gated(principalAdminAgent).route(routeOp{
			Method: http.MethodGet,
			Path:   "/server-test-admin",
			Handler: func(w http.ResponseWriter, r *http.Request) {
				adminCalls++
				writeJSON(w, http.StatusOK, map[string]string{"route": "admin"})
			},
		}),
	}
	h, err := buildHandler(specs, api.keys, d.GetMember, api.authPasswordChangedAt)
	if err != nil {
		t.Fatalf("buildHandler: %v", err)
	}

	t.Run("public route is served anonymously", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodGet, "/server-test-public", "", "")
		if rec.Code != http.StatusOK || rec.Body.String() != `{"route":"public"}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if publicCalls != 1 {
			t.Fatalf("public handler calls = %d, want 1", publicCalls)
		}
	})

	t.Run("gated route rejects an anonymous request", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodGet, "/server-test-admin", "", "")
		if rec.Code != http.StatusUnauthorized || rec.Body.String() != `{"error":{"code":"unauthorized","message":"missing credentials"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if adminCalls != 0 {
			t.Fatalf("admin handler calls = %d, want 0", adminCalls)
		}
	})

	t.Run("the principal choke rejects a plain agent", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodGet, "/server-test-admin", agent, "")
		if rec.Code != http.StatusForbidden || rec.Body.String() != `{"error":{"code":"forbidden","message":"principal not permitted"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if adminCalls != 0 {
			t.Fatalf("admin handler calls = %d, want 0", adminCalls)
		}
	})

	t.Run("the owner reaches the gated handler", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodGet, "/server-test-admin", owner, "")
		if rec.Code != http.StatusOK || rec.Body.String() != `{"route":"admin"}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
		if adminCalls != 1 {
			t.Fatalf("admin handler calls = %d, want 1", adminCalls)
		}
	})

	t.Run("an unknown api path is a JSON not-found", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodGet, "/api/server-test-missing", "", "")
		if rec.Code != http.StatusNotFound || rec.Body.String() != `{"error":{"code":"not_found","message":"not found"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
	})

	t.Run("a wrong method on a path-shaped route is method-not-allowed", func(t *testing.T) {
		rec := apiRequest(t, h, http.MethodPost, "/server-test-public", "", "{}")
		if rec.Code != http.StatusMethodNotAllowed || rec.Body.String() != `{"error":{"code":"method_not_allowed","message":"method not allowed"}}` {
			t.Fatalf("response = %d %q", rec.Code, rec.Body.String())
		}
	})

	t.Run("a non-loopback Host gets a one-day HSTS header on every kind of response and a loopback Host gets none", func(t *testing.T) {
		_, full, _, _ := newAPITestStack(t)
		for _, tc := range []struct {
			name       string
			target     string
			host       string
			wantStatus int
			wantHSTS   string
		}{
			{name: "api route, remote", target: "/api/auth/status", host: "station.example.com", wantStatus: http.StatusOK, wantHSTS: "max-age=86400"},
			{name: "api route, 127.0.0.1", target: "/api/auth/status", host: "127.0.0.1:7755", wantStatus: http.StatusOK, wantHSTS: ""},
			{name: "spa page, remote", target: "/", host: "station.example.com", wantStatus: http.StatusOK, wantHSTS: "max-age=86400"},
			{name: "spa page, localhost", target: "/", host: "localhost", wantStatus: http.StatusOK, wantHSTS: ""},
			{name: "spa page, [::1]", target: "/", host: "[::1]:7755", wantStatus: http.StatusOK, wantHSTS: "max-age=86400"},
			{name: "401, remote", target: "/api/auth/mfa", host: "station.example.com", wantStatus: http.StatusUnauthorized, wantHSTS: "max-age=86400"},
			{name: "401, LOCALHOST:80", target: "/api/auth/mfa", host: "LOCALHOST:80", wantStatus: http.StatusUnauthorized, wantHSTS: ""},
			{name: "api 404, remote", target: "/api/server-test-missing", host: "station.example.com", wantStatus: http.StatusNotFound, wantHSTS: "max-age=86400"},
			{name: "api 404, 127.0.0.1", target: "/api/server-test-missing", host: "127.0.0.1:7755", wantStatus: http.StatusNotFound, wantHSTS: ""},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rec := apiRequestAt(t, full, http.MethodGet, tc.target, tc.host, "", "")
				if rec.Code != tc.wantStatus {
					t.Fatalf("status = %d, want %d (%q)", rec.Code, tc.wantStatus, rec.Body.String())
				}
				if got := rec.Result().Header.Values("Strict-Transport-Security"); strings.Join(got, "|") != tc.wantHSTS {
					t.Fatalf("Strict-Transport-Security = %q, want %q", got, tc.wantHSTS)
				}
			})
		}
	})
}

func TestSpecsFor(t *testing.T) {
	api, _, d, owner := newAPITestServer(t)
	specs := specsFor(api)
	if got, ok := api.mcpTools["get_version"]; !ok || got.Method != http.MethodGet || got.Path != "/api/version" {
		t.Fatalf("get_version = %#v, present=%v", got, ok)
	}
	if _, ok := api.mcpTools["get_health"]; ok {
		t.Fatal("the excluded health probe appeared in the MCP tool index")
	}
	h, err := buildHandler(specs, api.keys, d.GetMember, api.authPasswordChangedAt)
	if err != nil {
		t.Fatalf("buildHandler: %v", err)
	}
	rec := apiRequest(t, h, http.MethodGet, "/api/document-history/global_context/global/not-an-id", owner, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnprocessableEntity)
	}
	if rec.Body.String() != `{"error":{"code":"validation_error","message":"Invalid format for parameter id: error binding string parameter: strconv.ParseInt: parsing \"not-an-id\": invalid syntax"}}` {
		t.Fatalf("invalid path parameter body = %q", rec.Body.String())
	}
}

func TestNewAPIServer(t *testing.T) {
	oldSHA, oldTime := buildSHA, buildTime
	t.Cleanup(func() {
		buildSHA = oldSHA
		buildTime = oldTime
	})
	buildSHA = "server-test-sha"
	buildTime = "2026-09-08T12:34:56+08:00"

	d := newAPITestDAL(t)
	frame := []byte("update-frame")
	if err := d.PutWardenCommand(WardenCommand{
		WardenID:   "warden-test",
		Verb:       "update",
		MemberID:   "member-test",
		Frame:      frame,
		EnqueuedTS: float64(time.Now().Unix()),
	}); err != nil {
		t.Fatalf("PutWardenCommand: %v", err)
	}
	hub := NewHub()
	keys := singleKeyring([]byte("server-test-secret"))
	api := newAPIServer(d, hub, keys, 1234, "/server-root")
	buildSHA = "changed-after-construction"
	buildTime = "changed-after-construction"

	if api.processSHA != "server-test-sha" || api.processTime != "2026-09-08T12:34:56+08:00" {
		t.Fatalf("process identity = %q / %q", api.processSHA, api.processTime)
	}
	started := newAPIServerWithBuild(nil, nil, keys, 1234, "/server-root", "startup-sha", "startup-time")
	if started.processSHA != "startup-sha" || started.processTime != "startup-time" {
		t.Fatalf("provided process identity = %q / %q", started.processSHA, started.processTime)
	}
	if api.dal != d || api.hub != hub || api.keys != keys || api.ownerTokenTTL != 1234 || api.root != "/server-root" {
		t.Fatalf("carrier dependencies = dal:%v hub:%v keys:%v ttl:%d root:%q", api.dal == d, api.hub == hub, api.keys == keys, api.ownerTokenTTL, api.root)
	}
	if api.agentTokenTTL != 604800 || api.telemetry == nil || api.gauge == nil || api.machineClaims == nil {
		t.Fatalf("constructor defaults are incomplete: agent ttl=%d telemetry=%v gauge=%v claims=%v", api.agentTokenTTL, api.telemetry != nil, api.gauge != nil, api.machineClaims != nil)
	}
	if api.suggestedRepliesReplyCard == nil || len(api.suggestedRepliesReplyCard) != 0 || api.suggestedRepliesTaskMessage == nil || len(api.suggestedRepliesTaskMessage) != 0 {
		t.Fatalf("suggested reply defaults = %#v / %#v", api.suggestedRepliesReplyCard, api.suggestedRepliesTaskMessage)
	}
	warden, err := fs.ReadFile(bindistFS(), "linux-amd64/ocwarden")
	if err != nil {
		t.Fatalf("no embedded warden, run make build-embed-assets: %v", err)
	}
	if got, want := api.binHashes["linux/amd64"]["ocwarden"], fmt.Sprintf("%x", sha256.Sum256(warden))[:12]; got != want {
		t.Fatalf("hash of the embedded linux/amd64 warden = %q, want %q", got, want)
	}
	got := hub.DrainWardenCommands("warden-test")
	if len(got) != 1 || got[0].Subject != "member-test" || string(got[0].Frame) != string(frame) {
		t.Fatalf("rehydrated commands = %#v, want one member-test update frame", got)
	}
}

func TestApplyKeepAlive(t *testing.T) {
	want := net.KeepAliveConfig{Enable: true, Idle: 15 * time.Second, Interval: 5 * time.Second, Count: 3}

	t.Run("a keep-alive connection receives the full config", func(t *testing.T) {
		conn := &serverTestKeepAliveConn{}
		applyKeepAlive(conn)
		if conn.config != want {
			t.Fatalf("keep-alive config = %#v, want %#v", conn.config, want)
		}
	})

	t.Run("a non-keep-alive connection is left usable", func(t *testing.T) {
		left, right := net.Pipe()
		t.Cleanup(func() {
			left.Close()
			right.Close()
		})
		applyKeepAlive(left)
	})

	t.Run("a socket option error does not escape", func(t *testing.T) {
		conn := &serverTestKeepAliveConn{err: errors.New("keep-alive unavailable")}
		applyKeepAlive(conn)
		if conn.config != want {
			t.Fatalf("keep-alive config = %#v, want %#v", conn.config, want)
		}
	})
}

func TestAccept(t *testing.T) {
	want := net.KeepAliveConfig{Enable: true, Idle: 15 * time.Second, Interval: 5 * time.Second, Count: 3}

	t.Run("an accepted connection is configured before return", func(t *testing.T) {
		conn := &serverTestKeepAliveConn{}
		base := &serverTestListener{conn: conn}
		wrapped := keepAliveListener{Listener: base}
		got, err := wrapped.Accept()
		if err != nil || got != conn {
			t.Fatalf("Accept() = %v, %v; want the accepted connection", got, err)
		}
		if base.calls != 1 {
			t.Fatalf("underlying Accept calls = %d, want 1", base.calls)
		}
		if conn.config != want {
			t.Fatalf("keep-alive config = %#v, want %#v", conn.config, want)
		}
	})

	t.Run("an underlying accept error is returned unchanged", func(t *testing.T) {
		wantErr := errors.New("listener closed")
		base := &serverTestListener{err: wantErr}
		wrapped := keepAliveListener{Listener: base}
		got, err := wrapped.Accept()
		if got != nil || !errors.Is(err, wantErr) {
			t.Fatalf("Accept() = %v, %v; want nil and %v", got, err, wantErr)
		}
		if base.calls != 1 {
			t.Fatalf("underlying Accept calls = %d, want 1", base.calls)
		}
	})
}

func TestCmdServe(t *testing.T) {
	if serveTestRanInChild(t) {
		return
	}
	w := newServeWorld(t)
	if got := w.entries(t); len(got) != 0 {
		t.Fatalf("fresh serve world is not empty: %v", got)
	}
	var out strings.Builder
	rc := cmdServe(w.env, true, true, &out)
	if rc != 1 {
		t.Fatalf("cmdServe returned %d, want the held-port refusal", rc)
	}
	if got := w.entries(t); len(got) == 0 {
		t.Fatalf("cmdServe did not touch the configured database; output:\n%s", out.String())
	}
	for _, want := range []string{
		"[ocserverd] --no-reconcile: reconcile producer disabled",
		"[ocserverd] --no-outsource: outsource-assignment scheduler disabled",
		"already in use",
	} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("cmdServe output lacks %q:\n%s", want, out.String())
		}
	}
	if strings.Contains(out.String(), "ocserverd serving on ") {
		t.Fatalf("cmdServe announced a server after bind failure:\n%s", out.String())
	}

	t.Run("backs up before migrating, and not again when nothing is left to migrate", func(t *testing.T) {
		w := newServeWorld(t)
		backupTestBootDoor(t, w.dbPath, func() {
			var out strings.Builder
			if rc := cmdServe(w.env, true, true, &out); rc != 1 || !strings.Contains(out.String(), "already in use") {
				t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
			}
		})
	})

	t.Run("a value past its deadline is destroyed on the way up and one inside it stays", func(t *testing.T) {
		const due, live = "rc-aaaaaaaaaaaa", "rc-bbbbbbbbbbbb"
		w := newServeWorld(t)
		db, err := openSQLite(w.dbPath)
		if err != nil {
			t.Fatalf("openSQLite: %v", err)
		}
		if err := runMigrations(db); err != nil {
			t.Fatalf("runMigrations: %v", err)
		}
		seed := NewDAL(db)
		if err := seed.putMemberWholeRowForTest(Member{ID: "kip", Name: "Kip", Kind: KindStaff, RoleKey: "engineer", RosterStatus: RosterStatusActive}); err != nil {
			t.Fatalf("seed member: %v", err)
		}
		for id, deadline := range map[string]float64{due: 1700000100, live: 4102444800} {
			if err := seed.PutReplyCard(ReplyCard{
				ID: id, FromMember: "kip", Kind: replyCardKindSecret, Summary: "the deploy key",
				Status: replyCardStatusAnswered, CreatedTS: 1700000000, AnsweredTS: 1700000000,
				SecretProvidedTS: 1700000000, SecretDestroyAfterTS: deadline,
			}); err != nil {
				t.Fatalf("seed card: %v", err)
			}
			if err := insertReplyCardSecretOn(seed.wdb, ReplyCardSecret{
				CardID: id, Nonce: []byte("dummy-aaaaaaaa"), ValueCT: []byte("dummy-aaaaaaaaaaaa"), KeyVersion: 1,
			}); err != nil {
				t.Fatalf("seed ciphertext: %v", err)
			}
		}
		db.Close()

		var out strings.Builder
		if rc := cmdServe(w.env, true, true, &out); rc != 1 {
			t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
		}

		if !strings.Contains(out.String(), "[ocserverd] secret-card boot sweep: destroyed 1 value(s)\n") {
			t.Fatalf("no boot sweep line in:\n%s", out.String())
		}
		after, err := openSQLite(w.dbPath)
		if err != nil {
			t.Fatalf("reopen: %v", err)
		}
		defer after.Close()
		d := NewDAL(after)
		for id, want := range map[string]struct {
			status     string
			deadline   float64
			ciphertext bool
		}{
			due:  {status: "expired", deadline: 0, ciphertext: false},
			live: {status: "answered", deadline: 4102444800, ciphertext: true},
		} {
			card, err := d.GetReplyCard(id)
			if err != nil || card == nil {
				t.Fatalf("card %s: %v %v", id, card, err)
			}
			if card.Status != want.status || card.SecretDestroyAfterTS != want.deadline {
				t.Fatalf("card %s = %#v, want %+v", id, card, want)
			}
			row, err := getReplyCardSecretOn(d.rdb, id)
			if err != nil {
				t.Fatalf("ciphertext %s: %v", id, err)
			}
			if (row != nil) != want.ciphertext {
				t.Fatalf("card %s ciphertext present = %v, want %v", id, row != nil, want.ciphertext)
			}
		}
	})
}

func TestServeWithoutItsConfigFileKeepsThePort(t *testing.T) {
	if serveTestRanInChild(t) {
		return
	}
	for _, tc := range []struct{ name, program, config string }{
		{"a second station", labProgram, ".officraft-lab/server/oc.toml"},
		{"a main station whose service names a file elsewhere", mainProgram, "elsewhere/main.toml"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newStationsHome(t)
			before := programPath
			programPath = func() (string, error) { return h.path(tc.program), nil }
			defer func() { programPath = before }()
			free, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			port := free.Addr().(*net.TCPAddr).Port
			free.Close()
			h.write(t, tc.config, fmt.Sprintf("[server]\nport = %d\n", port))
			env := envOf(map[string]string{
				envConfigPath: h.path(tc.config), "OC_NO_OPEN_BROWSER": "1", "OC_RELEASE_SITE_BASE": "http://127.0.0.1:9",
			})
			serveUntilUp := func() string {
				t.Helper()
				out := &lockedWriter{}
				rc := make(chan int, 1)
				go func() { rc <- cmdServe(env, true, true, out) }()
				for deadline := time.Now().Add(30 * time.Second); !strings.Contains(out.String(), "ocserverd serving on "); time.Sleep(20 * time.Millisecond) {
					select {
					case code := <-rc:
						t.Fatalf("serve ended with %d before it was up:\n%s", code, out.String())
					default:
					}
					if time.Now().After(deadline) {
						t.Fatalf("serve is not up:\n%s", out.String())
					}
				}
				// serve listens for the signal only once it answers.
				resp, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/api/version", port))
				if err != nil {
					t.Fatalf("no answer on the station's port: %v\n%s", err, out.String())
				}
				resp.Body.Close()
				if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
					t.Fatal(err)
				}
				if code := <-rc; code != 0 {
					t.Fatalf("serve ended with %d:\n%s", code, out.String())
				}
				return out.String()
			}
			serving := fmt.Sprintf("ocserverd serving on http://127.0.0.1:%d\n", port)
			if got := serveUntilUp(); !strings.Contains(got, serving) {
				t.Fatalf("with the config file: want %q in\n%s", serving, got)
			}
			if err := os.Remove(h.path(tc.config)); err != nil {
				t.Fatal(err)
			}
			want := fmt.Sprintf("[ocserverd] serve: port        = %d, the one this station last used\n", port)
			// Twice: a start without the file must not replace the stored port.
			for range 2 {
				if got := serveUntilUp(); !strings.Contains(got, serving) || !strings.Contains(got, want) {
					t.Fatalf("without the config file: want %q and %q in\n%s", want, serving, got)
				}
			}
		})
	}
}

func TestBindErrorMessage(t *testing.T) {
	t.Run("address in use names both the port and remedies", func(t *testing.T) {
		got := bindErrorMessage(8775, fmt.Errorf("listen: %w", syscall.EADDRINUSE))
		want := "port 8775 already in use — another process (very likely another officraft server) holds it. Free it, or move this instance: set [server].port in oc.toml, or OC_SERVE_PORT=<other>. Find the holder with: lsof -nP -iTCP:8775 -sTCP:LISTEN"
		if got != want {
			t.Fatalf("bindErrorMessage() = %q, want %q", got, want)
		}
	})

	t.Run("other errors retain their cause", func(t *testing.T) {
		got := bindErrorMessage(8776, errors.New("permission denied"))
		want := "cannot bind port 8776: permission denied"
		if got != want {
			t.Fatalf("bindErrorMessage() = %q, want %q", got, want)
		}
	})
}
