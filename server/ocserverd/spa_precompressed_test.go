package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestSPAServesTheChannelWasmFromItsGzipWithTheWasmType(t *testing.T) {
	raw := []byte("\x00asm\x01\x00\x00\x00 pretend module")
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	h := newFallbackHandler(nil, fstest.MapFS{
		"index.html":                {Data: []byte("<html></html>")},
		"channel/occhannel.wasm.gz": {Data: gz.Bytes()},
	})

	req := httptest.NewRequest("GET", "/channel/occhannel.wasm?v=abc", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate, br")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "application/wasm" ||
		rec.Header().Get("Content-Encoding") != "gzip" || !bytes.Equal(rec.Body.Bytes(), gz.Bytes()) {
		t.Fatalf("gzip client: code %d type %q encoding %q", rec.Code, rec.Header().Get("Content-Type"), rec.Header().Get("Content-Encoding"))
	}

	req = httptest.NewRequest("GET", "/channel/occhannel.wasm", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	body, _ := io.ReadAll(rec.Body)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" || !bytes.Equal(body, raw) {
		t.Fatalf("plain client: code %d encoding %q, body decompressed=%v", rec.Code, rec.Header().Get("Content-Encoding"), bytes.Equal(body, raw))
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/channel/missing.wasm", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing wasm: want 404, got %d", rec.Code)
	}
}
