package main

import (
	"fmt"
	"net/http"
	"net/url"
	"shared"
	"slices"
	"strings"
)

// consoleShellPaths is everything a console page loaded from another origin
// (a static host) reads on a direct connection, with its one method: what it
// needs to join the encrypted channel. 🔴 Never add a path that answers to a
// credential: everything else that page does goes through /api/channel, and a
// CORS grant here would open that path to the page outside the channel.
var consoleShellPaths = map[string]string{
	"/api/auth/status":         http.MethodGet,
	"/api/channel/join/start":  http.MethodPost,
	"/api/channel/join/finish": http.MethodPost,
}

const consoleShellPreflightMaxAge = "600"

// consoleShellCORS stands outside the enforce gate, which would refuse the
// preflight: a browser sends that without any of the request's own proof.
func consoleShellCORS(origins []string, next http.Handler) http.Handler {
	if len(origins) == 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, ok := consoleShellPaths[r.URL.Path]
		if !ok {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Add("Vary", "Origin")
		origin := r.Header.Get("Origin")
		if !slices.Contains(origins, origin) {
			next.ServeHTTP(w, r)
			return
		}
		h.Set("Access-Control-Allow-Origin", origin)
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", method)
			h.Set("Access-Control-Allow-Headers", "Content-Type")
			h.Set("Access-Control-Max-Age", consoleShellPreflightMaxAge)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// validateConsoleShellOrigin accepts only the exact text a browser sends in
// Origin: any other spelling would never match and would look configured.
func validateConsoleShellOrigin(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if u.Host == "" || u.Scheme+"://"+u.Host != raw || strings.ToLower(raw) != raw || strings.Contains(raw, "*") {
		return fmt.Errorf("must be an origin like https://name.github.io, without a path or trailing slash")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && shared.IsLoopbackHost(u.Host)) {
		return fmt.Errorf("must use https (http only for localhost and 127.0.0.1)")
	}
	if (u.Scheme == "https" && u.Port() == "443") || (u.Scheme == "http" && u.Port() == "80") {
		return fmt.Errorf("must leave out the default port, as browsers do")
	}
	return nil
}
