package main

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"strings"
)

// The signed console, for the page on a static host that opens it (frontend/frame/sw.js
// describes the format and checks it). Everything here is public, as it is at
// "/", so any origin may read it; what that page may do with the station is
// decided by consolePageCORS.
const (
	consoleBundlePrefix = "/console-bundle/"
	consoleBundleFile   = "console-bundle.signed"
)

func newConsoleBundleHandler(dist fs.FS) http.Handler {
	byHash := map[string]string{}
	signed, err := fs.ReadFile(dist, consoleBundleFile)
	if err == nil {
		var manifest struct {
			Files map[string]string `json:"files"`
		}
		_, body, _ := bytes.Cut(signed, []byte("\n"))
		if err := json.Unmarshal(body, &manifest); err != nil {
			log.Printf("[console] WARN: %s: %v", consoleBundleFile, err)
		}
		for path, hash := range manifest.Files {
			byHash[hash] = strings.TrimPrefix(path, "/")
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("X-Content-Type-Options", "nosniff")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		asked := strings.TrimPrefix(r.URL.Path, consoleBundlePrefix)
		// Text: nothing served here is to run as this station's own page, and a
		// CDN still compresses it.
		h.Set("Content-Type", "text/plain; charset=utf-8")
		if asked == "manifest" && signed != nil {
			h.Set("Cache-Control", "no-store")
			_, _ = w.Write(signed)
			return
		}
		name, ok := byHash[asked]
		if !ok {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		versioned := r.Clone(r.Context())
		versioned.URL = &url.URL{Path: r.URL.Path, RawQuery: "v=" + asked}
		if servePrecompressedWasm(w, versioned, dist, name) {
			return
		}
		data, err := fs.ReadFile(dist, name)
		if err != nil {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
		_, _ = w.Write(data)
	})
}
