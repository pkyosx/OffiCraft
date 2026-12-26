package main

// spa.go — the dashboard SPA embedded in the single binary. frontend/dist/ is a
// gitignored build artifact and go:embed cannot reach outside the module, so
// bin/build-webdist copies the build into webdist/; the committed .gitkeep keeps
// the embed pattern alive, so a build without the frontend still compiles and
// serves the build hint at "/".
//
// The fallback is deliberately OUT of the declarative route table (a static
// mount carries no auth label and derives no MCP tool). It holds only the bare
// "/" pattern, so every declared route wins.

import (
	"bytes"
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

// `all:` tolerates the .gitkeep-only placeholder state.
//
//go:embed all:webdist
var webdistEmbed embed.FS

func webdistFS() fs.FS {
	sub, err := fs.Sub(webdistEmbed, "webdist")
	if err != nil {
		panic(err)
	}
	return sub
}

const missingDistHTML = "<!doctype html><html lang='en'><head><meta charset='utf-8'>" +
	"<meta name='viewport' content='width=device-width,initial-scale=1'>" +
	"<title>officraft</title></head>" +
	`<body style="font-family:system-ui,sans-serif;background:#191C24;` +
	`color:#E7E8EE;padding:3rem;line-height:1.6">` +
	"<h1>officraft</h1>" +
	"<p>The API is running, but the dashboard has not been built yet.</p>" +
	`<pre style="background:#242832;padding:1rem;border-radius:8px;` +
	`color:#6FD6B0">cd frontend &amp;&amp; npm install &amp;&amp; npm run build</pre>` +
	"<p>API is live: " +
	"<a style='color:#6FD6B0' href='/api/health'>/api/health</a></p>" +
	"</body></html>"

func pathMatchesTemplate(template, path string) bool {
	ts := strings.Split(template, "/")
	ps := strings.Split(path, "/")
	if len(ts) != len(ps) {
		return false
	}
	for i := range ts {
		if strings.HasPrefix(ts[i], "{") && strings.HasSuffix(ts[i], "}") {
			if ps[i] == "" {
				return false
			}
			continue
		}
		if ts[i] != ps[i] {
			return false
		}
	}
	return true
}

// channelOnlyMeta is read by the console at startup (frontend
// channel/browserChannel.ts). It travels inside the page itself so a browser
// that has not joined never needs an unencrypted API answer to decide not to
// show the password form.
const channelOnlyMetaName = "oc-channel-only"

func stampShell(index []byte, channelOnly bool) []byte {
	v := "0"
	if channelOnly {
		v = "1"
	}
	meta := []byte(`<meta name="` + channelOnlyMetaName + `" content="` + v + `" />`)
	i := bytes.Index(index, []byte("<head>"))
	if i < 0 {
		return append(meta, index...)
	}
	i += len("<head>")
	out := make([]byte, 0, len(index)+len(meta))
	out = append(out, index[:i]...)
	out = append(out, meta...)
	return append(out, index[i:]...)
}

func serveShell(w http.ResponseWriter, r *http.Request, dist fs.FS, channelOnly func() bool) {
	index, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "dashboard unavailable")
		return
	}
	on := channelOnly != nil && channelOnly()
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	// The marker changes when enforce mode is switched; a cached shell (the CDN
	// in front of the station caches by default) would keep showing the old one.
	h.Set("Cache-Control", "no-cache, no-store, must-revalidate")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(stampShell(index, on))
	}
}

func newFallbackHandler(specs []RouteSpec, dist fs.FS) http.Handler {
	return newFallbackHandlerWithShell(specs, dist, nil)
}

func newFallbackHandlerWithShell(specs []RouteSpec, dist fs.FS, channelOnly func() bool) http.Handler {
	consoleBundle := newConsoleBundleHandler(dist)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if strings.HasPrefix(path, consoleBundlePrefix) {
			consoleBundle.ServeHTTP(w, r)
			return
		}

		// Route template hit ⇒ the method is wrong: a right-method request
		// would have matched the row's mux pattern and never reached here.
		for _, spec := range specs {
			if pathMatchesTemplate(spec.Path, path) {
				writeError(w, http.StatusMethodNotAllowed, "method not allowed")
				return
			}
		}

		// An AI tool would read the console page as a broken discovery document.
		if strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/.well-known/") {
			writeError(w, http.StatusNotFound, "not found")
			return
		}

		hasIndex := false
		if f, err := dist.Open("index.html"); err == nil {
			f.Close()
			hasIndex = true
		}

		name := strings.TrimPrefix(path, "/")
		if name != "" && !strings.HasSuffix(name, "/") {
			// The worker asks with ?v=<build hash> and keeps its own copy; an unversioned
			// request must still revalidate.
			wasmCache := "no-cache"
			if r.URL.Query().Get("v") != "" {
				wasmCache = cacheForever
			}
			if servePrecompressedWasm(w, r, dist, name, wasmCache) {
				return
			}
			if info, err := fs.Stat(dist, name); err == nil && !info.IsDir() {
				// A CDN that caches these under its default TTL keeps browsers on an
				// old service worker (and old channel client) for hours.
				if name == "sw.js" || strings.HasPrefix(name, "channel/") {
					w.Header().Set("Cache-Control", "no-cache")
				}
				http.ServeFileFS(w, r, dist, name)
				return
			}
		}

		if last := path[strings.LastIndex(path, "/")+1:]; strings.Contains(last, ".") {
			writeError(w, http.StatusNotFound, "not found")
			return
		}

		if hasIndex {
			if strings.HasPrefix(path, "/oauth/") {
				// The Allow page: a site that framed it could get the owner to press
				// Allow without seeing what for.
				w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
			}
			serveShell(w, r, dist, channelOnly)
			return
		}
		if path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(missingDistHTML))
			return
		}
		writeError(w, http.StatusNotFound, "not found")
	})
}
