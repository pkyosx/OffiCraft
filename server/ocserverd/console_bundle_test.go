package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

// Another origin reads the manifest and exactly the listed files, by their hash.
func TestConsoleBundle(t *testing.T) {
	page := "<head>page</head>"
	sum := sha256.Sum256([]byte(page))
	hash := hex.EncodeToString(sum[:])
	signed := "c2ln\n{\"files\":{\"/index.html\":\"" + hash + "\"}}"
	dist := fstest.MapFS{"index.html": {Data: []byte(page)}, "secret.txt": {Data: []byte("x")}, consoleBundleFile: {Data: []byte(signed)}}
	h := newFallbackHandlerWithShell(nil, dist, func() bool { return true })

	for _, c := range []struct {
		method, path string
		status       int
		body, cache  string
	}{
		{"GET", "/console-bundle/manifest", 200, signed, "no-store"},
		{"GET", "/console-bundle/" + hash, 200, page, "public, max-age=31536000, immutable"},
		{"GET", "/console-bundle/index.html", 404, "", ""},
		{"GET", "/console-bundle/secret.txt", 404, "", ""},
		{"POST", "/console-bundle/manifest", 405, "", ""},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
		body, _ := io.ReadAll(w.Body)
		got := w.Header()
		if w.Code != c.status || got.Get("Access-Control-Allow-Origin") != "*" || got.Get("Cache-Control") != c.cache || (c.status == http.StatusOK && (string(body) != c.body || got.Get("Content-Type") != "text/plain; charset=utf-8")) {
			t.Errorf("%s %s: %d %q %v", c.method, c.path, w.Code, body, got)
		}
	}
}
