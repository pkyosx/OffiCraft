package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strconv"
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
	signedLength := strconv.Itoa(len(signed))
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
		cache, length, body   string
	}
	for _, c := range []struct {
		name, signed, method, path, accept string
		want                               answer
	}{
		{"the signed list", signed, "GET", "manifest", "", answer{200, text, "", "no-store", signedLength, signed}},
		{"the signed list, headers only", signed, "HEAD", "manifest", "", answer{200, text, "", "no-store", signedLength, ""}},
		{"a listed file, unstamped and never as a page", signed, "GET", pageHash, "", answer{200, text, "", forever, "17", page}},
		{"a listed file, headers only", signed, "HEAD", pageHash, "", answer{200, text, "", forever, "17", ""}},
		{"the wasm, unpacked", signed, "GET", wasmHash, "", answer{200, "application/wasm", "", forever, "", wasm}},
		{"the wasm, packed in transit", signed, "GET", wasmHash, "gzip, br", answer{200, "application/wasm", "gzip", forever, strconv.Itoa(packed.Len()), packed.String()}},
		{"wasm that cannot be unpacked", signed, "GET", badHash, "", answer{500, jsonType, "", "no-store", "", `{"error":{"code":"internal_error","message":"corrupt channel/bad.wasm.gz"}}`}},
		{"a listed file the build lost", signed, "GET", goneHash, "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"a hash nobody listed", signed, "GET", strings.Repeat("0", 64), "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"a file by its name", signed, "GET", "index.html", "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"a file that is not listed", signed, "GET", "unlisted.txt", "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"the folder", signed, "GET", "", "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"another method", signed, "POST", "manifest", "", answer{405, jsonType, "", "no-store", "", `{"error":{"code":"method_not_allowed","message":"method not allowed"}}`}},
		{"a build without a key", "", "GET", "manifest", "", answer{404, jsonType, "", "no-store", "", unsigned}},
		{"a file of a build without a key", "", "GET", pageHash, "", answer{404, jsonType, "", "no-store", "", notFound}},
		{"a list without its signature line", strings.TrimPrefix(signed, "c2ln\n"), "GET", "manifest", "", answer{404, jsonType, "", "no-store", "", unsigned}},
		{"a list that is cut off", signed[:len(signed)-9], "GET", "manifest", "", answer{404, jsonType, "", "no-store", "", unsigned}},
	} {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(c.method, consoleBundlePrefix+c.path, nil)
			req.Header.Set("Accept-Encoding", c.accept)
			rec := httptest.NewRecorder()
			newFallbackHandler(nil, built(c.signed)).ServeHTTP(rec, req)
			h := rec.Header()
			got := answer{rec.Code, h.Get("Content-Type"), h.Get("Content-Encoding"), h.Get("Cache-Control"), h.Get("Content-Length"), strings.TrimSpace(rec.Body.String())}
			if got != c.want {
				t.Errorf("got  %#v\nwant %#v", got, c.want)
			}
			if h.Get("Access-Control-Allow-Origin") != "*" || h.Get("X-Content-Type-Options") != "nosniff" {
				t.Errorf("another origin must be able to read this, and only as what it is: %v", h)
			}
		})
	}

	t.Run("a file is never read as a whole, and not at all for its headers", func(t *testing.T) {
		const size = 1 << 20
		dist := &readCountingFS{FS: fstest.MapFS{
			"index.html":      {Data: bytes.Repeat([]byte("x"), size)},
			consoleBundleFile: {Data: []byte(signed)},
		}}
		handler := newFallbackHandler(nil, dist)
		for _, c := range []struct {
			method            string
			wantRead, atMost  int
			wantLength, wantN string
		}{
			{"HEAD", 0, 0, "1048576", "0"},
			{"GET", size, 64 << 10, "1048576", "1048576"},
		} {
			dist.read, dist.largest = 0, 0
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(c.method, consoleBundlePrefix+pageHash, nil))
			if rec.Code != 200 || rec.Header().Get("Content-Length") != c.wantLength || strconv.Itoa(rec.Body.Len()) != c.wantN {
				t.Errorf("%s: got %d, length %s, %d bytes", c.method, rec.Code, rec.Header().Get("Content-Length"), rec.Body.Len())
			}
			if dist.read != c.wantRead || dist.largest > c.atMost {
				t.Errorf("%s: read %d bytes, up to %d at once; want %d, up to %d", c.method, dist.read, dist.largest, c.wantRead, c.atMost)
			}
		}
	})

	t.Run("a station without a signed console serves its own page as before", func(t *testing.T) {
		rec := httptest.NewRecorder()
		newFallbackHandler(nil, built("")).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "page</head>") {
			t.Errorf("got %d %q", rec.Code, rec.Body.String())
		}
	})
}

// readCountingFS counts what is read from its files, and hides every shortcut
// that would hand out a whole file.
type readCountingFS struct {
	fs.FS
	read, largest int
}

func (c *readCountingFS) Open(name string) (fs.File, error) {
	f, err := c.FS.Open(name)
	if err != nil {
		return nil, err
	}
	return &readCountingFile{File: f, fs: c}, nil
}

type readCountingFile struct {
	fs.File
	fs *readCountingFS
}

func (f *readCountingFile) Read(p []byte) (int, error) {
	n, err := f.File.Read(p)
	f.fs.read += n
	f.fs.largest = max(f.fs.largest, n)
	return n, err
}

func (f *readCountingFile) Seek(offset int64, whence int) (int64, error) {
	return f.File.(io.Seeker).Seek(offset, whence)
}
