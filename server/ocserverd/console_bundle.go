package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"strings"
	"time"
)

// The signed console, for the page on a static host that opens it (frontend/frame/sw.js
// describes the format and checks it). Everything here is public, as it is at
// "/", so any origin may read it; what that page may do with the station is
// decided by consolePageCORS.
const (
	consoleBundlePrefix = "/console-bundle/"
	consoleBundleFile   = "console-bundle.signed"
	// Whatever the file is: nothing served here is to run as this station's own
	// page, and a CDN still compresses text.
	consoleBundleType = "text/plain; charset=utf-8"
)

// readConsoleBundle returns the signed file and the listed files' names by hash.
// Both are nil for a build whose console was not signed. The signature is not
// checked: only the page knows which keys it trusts.
func readConsoleBundle(dist fs.FS) (signed []byte, nameByHash map[string]string, err error) {
	signed, err = fs.ReadFile(dist, consoleBundleFile)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	_, body, found := bytes.Cut(signed, []byte("\n"))
	if !found {
		return nil, nil, errors.New("no signature line")
	}
	var manifest struct {
		Files map[string]string `json:"files"`
	}
	if err := json.Unmarshal(body, &manifest); err != nil {
		return nil, nil, err
	}
	nameByHash = make(map[string]string, len(manifest.Files))
	for path, hash := range manifest.Files {
		nameByHash[hash] = strings.TrimPrefix(path, "/")
	}
	return signed, nameByHash, nil
}

func newConsoleBundleHandler(dist fs.FS) http.Handler {
	signed, nameByHash, err := readConsoleBundle(dist)
	if err != nil {
		log.Printf("[console] WARN: %s cannot be read, so a page on a static host cannot open this console: %v", consoleBundleFile, err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("X-Content-Type-Options", "nosniff")
		// Until the answer is known to be a file: a kept "not found" would outlive
		// the update that brings the file.
		h.Set("Cache-Control", "no-store")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		asked := strings.TrimPrefix(r.URL.Path, consoleBundlePrefix)
		if asked == "manifest" {
			if signed == nil {
				writeError(w, http.StatusNotFound, "this station has no signed console")
				return
			}
			h.Set("Content-Type", consoleBundleType)
			http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(signed))
			return
		}
		name, listed := nameByHash[asked]
		if !listed {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		if servePrecompressedWasm(w, r, dist, name, cacheForever) {
			return
		}
		if info, err := fs.Stat(dist, name); err != nil || info.IsDir() {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		h.Set("Content-Type", consoleBundleType)
		h.Set("Cache-Control", cacheForever)
		http.ServeFileFS(w, r, dist, name)
	})
}
