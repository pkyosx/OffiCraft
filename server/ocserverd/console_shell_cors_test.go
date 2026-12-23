package main

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

const testShellOrigin = "https://name.github.io"

func TestConsoleShellCORS(t *testing.T) {
	corsHeaders := []string{
		"Access-Control-Allow-Origin", "Access-Control-Allow-Methods", "Access-Control-Allow-Headers",
		"Access-Control-Max-Age", "Access-Control-Allow-Credentials", "Access-Control-Expose-Headers", "Vary",
	}
	type answer struct {
		status int
		cors   map[string]string
	}
	ask := func(t *testing.T, origins []string, method, path, origin, preflightFor string) answer {
		t.Helper()
		dal := newAPITestDAL(t)
		if err := seedOutOfBox(dal); err != nil {
			t.Fatalf("seed: %v", err)
		}
		// Enforce mode refuses a direct preflight, so the shell must get past it.
		if err := dal.PutSetting(settingChannelEnforce, "true"); err != nil {
			t.Fatalf("enforce: %v", err)
		}
		api := newAPIServer(dal, NewHub(), singleKeyring([]byte(interopSecret)), 3600, "../..")
		api.consoleShellOrigins = origins
		h, err := buildAPIHandler(api, dal.GetMember)
		if err != nil {
			t.Fatalf("buildAPIHandler: %v", err)
		}
		req := httptest.NewRequest(method, path, strings.NewReader("{}"))
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if preflightFor != "" {
			req.Header.Set("Access-Control-Request-Method", preflightFor)
			req.Header.Set("Access-Control-Request-Headers", "content-type")
		} else if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		got := answer{status: rec.Code, cors: map[string]string{}}
		for _, name := range corsHeaders {
			if v := rec.Header().Values(name); len(v) > 0 {
				got.cors[name] = strings.Join(v, ",")
			}
		}
		return got
	}

	configured := []string{"https://other.example", testShellOrigin}
	allowed := map[string]string{"Access-Control-Allow-Origin": testShellOrigin, "Vary": "Origin"}
	preflight := func(method string) map[string]string {
		return map[string]string{
			"Access-Control-Allow-Origin": testShellOrigin, "Vary": "Origin", "Access-Control-Allow-Methods": method,
			"Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600",
		}
	}
	varyOnly := map[string]string{"Vary": "Origin"}
	none := map[string]string{}

	tests := []struct {
		name         string
		origins      []string
		method, path string
		origin       string
		preflightFor string
		want         answer
	}{
		{"status, allowed origin", configured, "GET", "/api/auth/status", testShellOrigin, "", answer{200, allowed}},
		{"join start, allowed origin: a refusal is readable too", configured, "POST", "/api/channel/join/start", testShellOrigin, "", answer{422, allowed}},
		{"join finish, allowed origin: a refusal is readable too", configured, "POST", "/api/channel/join/finish", testShellOrigin, "", answer{422, allowed}},
		{"preflight for status", configured, "OPTIONS", "/api/auth/status", testShellOrigin, "GET", answer{204, preflight("GET")}},
		{"preflight for join start", configured, "OPTIONS", "/api/channel/join/start", testShellOrigin, "POST", answer{204, preflight("POST")}},
		{"preflight for join finish", configured, "OPTIONS", "/api/channel/join/finish", testShellOrigin, "POST", answer{204, preflight("POST")}},

		{"origin not listed", configured, "GET", "/api/auth/status", "https://evil.example", "", answer{200, varyOnly}},
		{"origin that only starts like a listed one", configured, "GET", "/api/auth/status", testShellOrigin + ".evil.example", "", answer{200, varyOnly}},
		{"listed host over http", configured, "GET", "/api/auth/status", "http://name.github.io", "", answer{200, varyOnly}},
		{"the null origin", configured, "GET", "/api/auth/status", "null", "", answer{200, varyOnly}},
		{"no origin", configured, "GET", "/api/auth/status", "", "", answer{200, varyOnly}},
		{"preflight from an origin not listed", configured, "OPTIONS", "/api/channel/join/start", "https://evil.example", "POST", answer{403, varyOnly}},

		{"not configured: status", nil, "GET", "/api/auth/status", testShellOrigin, "", answer{200, none}},
		{"not configured: preflight", nil, "OPTIONS", "/api/channel/join/start", testShellOrigin, "POST", answer{403, none}},

		{"another public path", configured, "GET", "/api/version", testShellOrigin, "", answer{200, none}},
		{"the console page", configured, "GET", "/", testShellOrigin, "", answer{200, none}},
		{"an owner route", configured, "GET", "/api/settings", testShellOrigin, "", answer{403, none}},
		{"password sign-in", configured, "OPTIONS", "/api/login", testShellOrigin, "POST", answer{403, none}},
		{"passkey join", configured, "OPTIONS", "/api/channel/join/passkey/start", testShellOrigin, "POST", answer{403, none}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ask(t, tt.origins, tt.method, tt.path, tt.origin, tt.preflightFor); !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}
