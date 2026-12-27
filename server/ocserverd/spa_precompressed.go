package main

import (
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"strconv"
	"strings"
)

// servePrecompressedWasm answers /x.wasm from the x.wasm.gz the frontend build
// ships (the uncompressed file would add ~10 MB to this binary). The content
// type must be application/wasm or the service worker cannot compile it.
func servePrecompressedWasm(w http.ResponseWriter, r *http.Request, dist fs.FS, name string) bool {
	if !strings.HasSuffix(name, ".wasm") {
		return false
	}
	f, err := dist.Open(name + ".gz")
	if err != nil {
		return false
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/wasm")
	w.Header().Set("Vary", "Accept-Encoding")
	// The worker asks with ?v=<build hash> and keeps its own copy; an unversioned
	// request must still revalidate.
	if r.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	if acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		if st, err := f.Stat(); err == nil {
			w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		}
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = io.Copy(w, f)
		}
		return true
	}
	zr, err := gzip.NewReader(f)
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusInternalServerError, "corrupt "+name+".gz")
		return true
	}
	defer zr.Close()
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, zr)
	}
	return true
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		enc, q, _ := strings.Cut(strings.TrimSpace(part), ";")
		if strings.EqualFold(strings.TrimSpace(enc), "gzip") && strings.TrimSpace(q) != "q=0" {
			return true
		}
	}
	return false
}
