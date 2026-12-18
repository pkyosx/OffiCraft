package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestShellCarriesChannelOnlyMarker(t *testing.T) {
	dist := fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><head><title>x</title></head><body></body></html>")},
		"sw.js":      &fstest.MapFile{Data: []byte("SW")},
	}
	on := false
	h := newFallbackHandlerWithShell(nil, dist, func() bool { return on })
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}

	for _, tc := range []struct {
		on   bool
		want string
	}{
		{false, `<head><meta name="oc-channel-only" content="0" /><title>`},
		{true, `<head><meta name="oc-channel-only" content="1" /><title>`},
	} {
		on = tc.on
		for _, path := range []string{"/", "/settings", "/diff"} {
			rec := get(path)
			if rec.Code != http.StatusOK {
				t.Fatalf("on=%v %s: status %d", tc.on, path, rec.Code)
			}
			if body := rec.Body.String(); !strings.Contains(body, tc.want) {
				t.Fatalf("on=%v %s: body %q lacks %q", tc.on, path, body, tc.want)
			}
			if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
				t.Fatalf("on=%v %s: Cache-Control %q, want no-store", tc.on, path, cc)
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
				t.Fatalf("on=%v %s: Content-Type %q", tc.on, path, ct)
			}
		}
	}

	t.Run("a nil state stamps off", func(t *testing.T) {
		rec := httptest.NewRecorder()
		newFallbackHandler(nil, dist).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
		if !strings.Contains(rec.Body.String(), `content="0"`) {
			t.Fatalf("body %q", rec.Body.String())
		}
	})

	t.Run("static files are not stamped", func(t *testing.T) {
		on = true
		if body := get("/sw.js").Body.String(); body != "SW" {
			t.Fatalf("sw.js body %q", body)
		}
	})
}

// The page registers the worker at /sw.js?rev=<build hash> and the worker
// imports /channel/*.js with the same query: the query must not change what is
// served, and those files keep no-cache.
func TestWorkerFilesServedWhateverTheQuery(t *testing.T) {
	dist := fstest.MapFS{
		"index.html":       &fstest.MapFile{Data: []byte("<!doctype html><html><head></head><body></body></html>")},
		"sw.js":            &fstest.MapFile{Data: []byte("SW")},
		"channel/build.js": &fstest.MapFile{Data: []byte("BUILD")},
	}
	h := newFallbackHandlerWithShell(nil, dist, func() bool { return false })
	for path, want := range map[string]string{
		"/sw.js?rev=0123456789abcdef":            "SW",
		"/channel/build.js?rev=0123456789abcdef": "BUILD",
	} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Fatalf("%s: status %d body %q, want %q", path, rec.Code, rec.Body.String(), want)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("%s: Cache-Control %q, want no-cache", path, cc)
		}
	}
}
