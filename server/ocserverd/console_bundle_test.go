package main

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestConsoleBundle(t *testing.T) {
	const (
		page     = "<head>page</head>"
		pageHash = "1f3870be274f6c49b3e31a0c6728957f1f3870be274f6c49b3e31a0c6728957f"
		wasm     = "\x00asm pretend module"
		wasmHash = "2f3870be274f6c49b3e31a0c6728957f1f3870be274f6c49b3e31a0c6728957f"
		badHash  = "3f3870be274f6c49b3e31a0c6728957f1f3870be274f6c49b3e31a0c6728957f"
		goneHash = "4f3870be274f6c49b3e31a0c6728957f1f3870be274f6c49b3e31a0c6728957f"
		signed   = "c2ln\n" + `{"format":1,"files":{"/index.html":"` + pageHash + `","/channel/c.wasm":"` + wasmHash +
			`","/channel/bad.wasm":"` + badHash + `","/gone.js":"` + goneHash + `"}}`
		forever  = "public, max-age=31536000, immutable"
		text     = "text/plain; charset=utf-8"
		jsonType = "application/json"
		notFound = `{"error":{"code":"not_found","message":"not found"}}`
		unsigned = `{"error":{"code":"not_found","message":"this station has no signed console"}}`
	)
	var packed bytes.Buffer
	zw := gzip.NewWriter(&packed)
	_, _ = zw.Write([]byte(wasm))
	_ = zw.Close()
	built := func(signed string) fstest.MapFS {
		dist := fstest.MapFS{
			"index.html":          {Data: []byte(page)},
			"channel/c.wasm.gz":   {Data: packed.Bytes()},
			"channel/bad.wasm.gz": {Data: []byte("not gzip")},
			"unlisted.txt":        {Data: []byte("x")},
		}
		if signed != "" {
			dist[consoleBundleFile] = &fstest.MapFile{Data: []byte(signed)}
		}
		return dist
	}

	type answer struct {
		status                int
		contentType, encoding string
		cache, body           string
	}
	for _, c := range []struct {
		name, signed, method, path, accept string
		want                               answer
	}{
		{"the signed list", signed, "GET", "manifest", "", answer{200, text, "", "no-store", signed}},
		{"the signed list, headers only", signed, "HEAD", "manifest", "", answer{200, text, "", "no-store", ""}},
		{"a listed file, unstamped and never as a page", signed, "GET", pageHash, "", answer{200, text, "", forever, page}},
		{"a listed file, headers only", signed, "HEAD", pageHash, "", answer{200, text, "", forever, ""}},
		{"the wasm, unpacked", signed, "GET", wasmHash, "", answer{200, "application/wasm", "", forever, wasm}},
		{"the wasm, packed in transit", signed, "GET", wasmHash, "gzip, br", answer{200, "application/wasm", "gzip", forever, packed.String()}},
		{"wasm that cannot be unpacked", signed, "GET", badHash, "", answer{500, jsonType, "", "no-store", `{"error":{"code":"internal_error","message":"corrupt channel/bad.wasm.gz"}}`}},
		{"a listed file the build lost", signed, "GET", goneHash, "", answer{404, jsonType, "", "no-store", notFound}},
		{"a hash nobody listed", signed, "GET", strings.Repeat("0", 64), "", answer{404, jsonType, "", "no-store", notFound}},
		{"a file by its name", signed, "GET", "index.html", "", answer{404, jsonType, "", "no-store", notFound}},
		{"a file that is not listed", signed, "GET", "unlisted.txt", "", answer{404, jsonType, "", "no-store", notFound}},
		{"the folder", signed, "GET", "", "", answer{404, jsonType, "", "no-store", notFound}},
		{"another method", signed, "POST", "manifest", "", answer{405, jsonType, "", "no-store", `{"error":{"code":"method_not_allowed","message":"method not allowed"}}`}},
		{"a build without a key", "", "GET", "manifest", "", answer{404, jsonType, "", "no-store", unsigned}},
		{"a file of a build without a key", "", "GET", pageHash, "", answer{404, jsonType, "", "no-store", notFound}},
		{"a list without its signature line", strings.TrimPrefix(signed, "c2ln\n"), "GET", "manifest", "", answer{404, jsonType, "", "no-store", unsigned}},
		{"a list that is cut off", signed[:len(signed)-9], "GET", "manifest", "", answer{404, jsonType, "", "no-store", unsigned}},
	} {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(c.method, consoleBundlePrefix+c.path, nil)
			req.Header.Set("Accept-Encoding", c.accept)
			rec := httptest.NewRecorder()
			newFallbackHandler(nil, built(c.signed)).ServeHTTP(rec, req)
			h := rec.Header()
			got := answer{rec.Code, h.Get("Content-Type"), h.Get("Content-Encoding"), h.Get("Cache-Control"), strings.TrimSpace(rec.Body.String())}
			if got != c.want {
				t.Errorf("got  %#v\nwant %#v", got, c.want)
			}
			if h.Get("Access-Control-Allow-Origin") != "*" || h.Get("X-Content-Type-Options") != "nosniff" {
				t.Errorf("another origin must be able to read this, and only as what it is: %v", h)
			}
		})
	}

	t.Run("a station without a signed console serves its own page as before", func(t *testing.T) {
		rec := httptest.NewRecorder()
		newFallbackHandler(nil, built("")).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "page</head>") {
			t.Errorf("got %d %q", rec.Code, rec.Body.String())
		}
	})
}
