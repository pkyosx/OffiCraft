package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"shared"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const (
	consolePagePath = "/api/channel/console-page"
	testPageURL     = "https://pkyosx.github.io/OffiCraft/"
	testPageOrigin  = "https://pkyosx.github.io"
	otherPageURL    = "https://name.github.io/console/"
	otherPageOrigin = "https://name.github.io"
)

func consolePageBody(enabled string) string {
	return `{"enabled":` + enabled + `,"url":"https://pkyosx.github.io/OffiCraft/"}`
}

// builtWithPage makes the rest of the test run as a build whose page is at url.
func builtWithPage(t *testing.T, url string) {
	t.Helper()
	official := consolePageURL
	consolePageURL = url
	t.Cleanup(func() { consolePageURL = official })
}

// consolePageStation is a joined station with enforce mode on, its browser
// holding owner, and the machine m-box joined.
type consolePageStation struct {
	joinedStation
	owner    string
	boxKeyID string
}

func newConsolePageStation(t *testing.T) consolePageStation {
	t.Helper()
	js := newJoinedStation(t)
	js.api.credentialFailureFloor = 10 * time.Millisecond
	putTestWarden(t, js.api, "m-box")
	box := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
	return consolePageStation{joinedStation: js, owner: js.turnOnThroughChannel(t, js.signInDirect(t)), boxKeyID: box.ID}
}

func (cs consolePageStation) boxStream(t *testing.T) eventStream {
	t.Helper()
	tok, err := cs.api.mintWardenToken(Member{ID: "m-box", Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	return openEventStream(t, machineStreamClient(t, cs.srv.URL, testP256Key(t, 0x35), cs.api.channelID.spki), "https://station/api/events", tok)
}

func (cs consolePageStation) save(t *testing.T, enabled string) {
	t.Helper()
	code, body := channelCall(t, cs.browser, "POST", consolePagePath, cs.owner, `{"enabled":`+enabled+`}`)
	if code != http.StatusOK || !strings.HasPrefix(body, `{"enabled":`+enabled+`,`) {
		t.Fatalf("turn the console page on: %s: want 200, got %d %s", enabled, code, body)
	}
}

// joinFrom joins the Ed25519 browser key built from seed by password, from a
// page at origin, and returns the key id.
func (cs consolePageStation) joinFrom(t *testing.T, origin string, seed byte) string {
	t.Helper()
	r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, seed), relay{origin: origin})
	if r.stage != "ok" {
		t.Fatalf("join from %q: stopped at %s: %d %s", origin, r.stage, r.status, r.body)
	}
	return r.reply.KeyID
}

// registerThrough registers the browser key built from newSeed on a request
// sent through the channel with the key built from peerSeed.
func (cs consolePageStation) registerThrough(t *testing.T, peerSeed, newSeed byte) string {
	t.Helper()
	code, body, res := registerBrowser(t, cs.joinedStation, cs.channelClientFor(t, peerSeed), cs.owner, newSeed)
	if code != http.StatusOK {
		t.Fatalf("register key %x through the channel: want 200, got %d %s", newSeed, code, body)
	}
	return res.KeyID
}

func (cs consolePageStation) stream(t *testing.T, seed byte) eventStream {
	t.Helper()
	return openEventStream(t, channelStreamClient(t, cs.srv.URL, seed, cs.api.channelID.spki), "https://station/api/events", cs.owner)
}

func testBrowserKeySPKI(t *testing.T, seed byte) []byte {
	t.Helper()
	spki, err := x509.MarshalPKIXPublicKey(testEd25519Key(seed).Public())
	if err != nil {
		t.Fatal(err)
	}
	return spki
}

func wantStreamStaysOpen(t *testing.T, es eventStream, whose string) {
	t.Helper()
	quiet := time.After(500 * time.Millisecond)
	for {
		select {
		case _, ok := <-es.lines:
			if !ok {
				t.Errorf("%s: its event stream ended", whose)
				return
			}
		case <-quiet:
			return
		}
	}
}

// corsAnswer is the status and every CORS header of a direct request.
type corsAnswer struct {
	status int
	cors   map[string]string
}

func askCORS(t *testing.T, h http.Handler, method, path, origin, preflightFor string) corsAnswer {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader("{}"))
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if preflightFor != "" {
		req.Header.Set("Access-Control-Request-Method", preflightFor)
		req.Header.Set("Access-Control-Request-Headers", "content-type")
	} else if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	got := corsAnswer{status: rec.Code, cors: map[string]string{}}
	for name, v := range rec.Header() {
		if strings.HasPrefix(name, "Access-Control-") || name == "Vary" {
			got.cors[name] = strings.Join(v, ",")
		}
	}
	return got
}

func TestConsolePageCORS(t *testing.T) {
	const on = `{"enabled":true,"url":"` + testPageURL + `"}`
	const off = `{"enabled":false,"url":"` + testPageURL + `"}`
	allowed := map[string]string{"Access-Control-Allow-Origin": testPageOrigin, "Vary": "Origin"}
	preflight := func(method string) map[string]string {
		return map[string]string{
			"Access-Control-Allow-Origin": testPageOrigin, "Vary": "Origin", "Access-Control-Allow-Methods": method,
			"Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600",
		}
	}
	varyOnly := map[string]string{"Vary": "Origin"}
	none := map[string]string{}

	for _, tt := range []struct {
		name, page, enforce string
		method, path        string
		origin              string
		preflightFor        string
		want                corsAnswer
	}{
		{"status", on, "true", "GET", "/api/auth/status", testPageOrigin, "", corsAnswer{200, allowed}},
		{"join start: a refusal is readable too", on, "true", "POST", "/api/channel/join/start", testPageOrigin, "", corsAnswer{422, allowed}},
		{"join finish: a refusal is readable too", on, "true", "POST", "/api/channel/join/finish", testPageOrigin, "", corsAnswer{422, allowed}},
		{"preflight for status", on, "true", "OPTIONS", "/api/auth/status", testPageOrigin, "GET", corsAnswer{204, preflight("GET")}},
		{"preflight for join start", on, "true", "OPTIONS", "/api/channel/join/start", testPageOrigin, "POST", corsAnswer{204, preflight("POST")}},
		{"preflight for join finish", on, "true", "OPTIONS", "/api/channel/join/finish", testPageOrigin, "POST", corsAnswer{204, preflight("POST")}},

		{"another origin", on, "true", "GET", "/api/auth/status", "https://evil.example", "", corsAnswer{200, varyOnly}},
		{"the origin of a page set in an earlier version", `{"enabled":true,"url":"` + otherPageURL + `"}`, "true", "GET", "/api/auth/status", otherPageOrigin, "", corsAnswer{200, varyOnly}},
		{"an origin that only starts like the page's", on, "true", "GET", "/api/auth/status", testPageOrigin + ".evil.example", "", corsAnswer{200, varyOnly}},
		{"the page's host over http", on, "true", "GET", "/api/auth/status", "http://pkyosx.github.io", "", corsAnswer{200, varyOnly}},
		{"the null origin", on, "true", "GET", "/api/auth/status", "null", "", corsAnswer{200, varyOnly}},
		{"no origin", on, "true", "GET", "/api/auth/status", "", "", corsAnswer{200, varyOnly}},
		{"preflight from another origin", on, "true", "OPTIONS", "/api/channel/join/start", "https://evil.example", "POST", corsAnswer{403, varyOnly}},

		{"page off", off, "true", "GET", "/api/auth/status", testPageOrigin, "", corsAnswer{200, varyOnly}},
		{"page off: preflight", off, "true", "OPTIONS", "/api/channel/join/start", testPageOrigin, "POST", corsAnswer{403, varyOnly}},
		{"page never set", "", "true", "GET", "/api/auth/status", testPageOrigin, "", corsAnswer{200, varyOnly}},
		{"damaged setting", `{"enabled":tr`, "true", "GET", "/api/auth/status", testPageOrigin, "", corsAnswer{200, varyOnly}},
		{"enforce mode off", on, "false", "GET", "/api/auth/status", testPageOrigin, "", corsAnswer{200, varyOnly}},

		{"another public path", on, "true", "GET", "/api/version", testPageOrigin, "", corsAnswer{200, none}},
		{"an owner route", on, "true", "GET", "/api/settings", testPageOrigin, "", corsAnswer{403, none}},
		{"password sign-in", on, "true", "OPTIONS", "/api/login", testPageOrigin, "POST", corsAnswer{403, none}},
		{"passkey join", on, "true", "OPTIONS", "/api/channel/join/passkey/start", testPageOrigin, "POST", corsAnswer{403, none}},
		{"the channel entry", on, "true", "GET", "/api/channel", testPageOrigin, "", corsAnswer{503, none}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			st := newEnforceStack(t)
			settings := map[string]string{settingChannelEnforce: tt.enforce}
			if tt.page != "" {
				settings[settingConsolePage] = tt.page
			}
			for k, v := range settings {
				if err := st.dal.PutSetting(k, v); err != nil {
					t.Fatal(err)
				}
			}
			if got := askCORS(t, st.api.loopback, tt.method, tt.path, tt.origin, tt.preflightFor); !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("got %+v, want %+v", got, tt.want)
			}
		})
	}

	t.Run("saving the setting takes effect on the next request", func(t *testing.T) {
		cs := newConsolePageStation(t)
		for _, step := range []struct {
			enabled string
			want    map[string]string
		}{{"true", allowed}, {"false", varyOnly}} {
			cs.save(t, step.enabled)
			if got := askCORS(t, cs.api.loopback, "GET", "/api/auth/status", testPageOrigin, ""); !reflect.DeepEqual(got.cors, step.want) {
				t.Errorf("enabled %s: got %v, want %v", step.enabled, got.cors, step.want)
			}
		}
	})
}

func TestConsolePageAddressOfTheBuild(t *testing.T) {
	for _, tt := range []struct{ url, origin string }{
		{"https://name.github.io/console/", "https://name.github.io"},
		{"https://name.github.io/", "https://name.github.io"},
		{"https://name.github.io:8443/a/B/", "https://name.github.io:8443"},
		{"http://localhost:4173/OffiCraft/", "http://localhost:4173"},
		{"http://127.0.0.1/", "http://127.0.0.1"},
	} {
		t.Run(tt.url+": a browser there may join and use the station's passkeys, and the status names it", func(t *testing.T) {
			cs := newConsolePageStation(t)
			builtWithPage(t, tt.url)
			cs.save(t, "true")
			if got := askCORS(t, cs.api.loopback, "GET", "/api/auth/status", tt.origin, "").cors["Access-Control-Allow-Origin"]; got != tt.origin {
				t.Errorf("a browser at %s: want it allowed, got %q", tt.origin, got)
			}
			if got := askCORS(t, cs.api.loopback, "GET", "/api/auth/status", testPageOrigin, "").cors["Access-Control-Allow-Origin"]; got != "" {
				t.Errorf("a browser at the official page: want it not allowed, got %q", got)
			}
			if code, body := channelCall(t, cs.browser, "GET", "/.well-known/webauthn", "", ""); code != http.StatusOK || body != `{"origins":["`+tt.origin+`"]}` {
				t.Errorf("origins that may use the station's passkeys: want only %s, got %d %s", tt.origin, code, body)
			}
			if _, body := channelCall(t, cs.browser, "GET", "/api/channel/status", cs.owner, ""); !strings.HasSuffix(body, `,"console_page":{"enabled":true,"url":"`+tt.url+`"}}`) {
				t.Errorf("status: want it to name %s, got %s", tt.url, body)
			}
		})
	}

	for _, url := range []string{
		"name.github.io/console/",
		"https:///console/",
		"https://name.github.io",
		"https://name.github.io/console",
		"https://name.github.io/console/?a=/",
		"https://name.github.io/console/#/",
		"https://user@name.github.io/console/",
		"https://Name.github.io/console/",
		"https://name.github.io:443/console/",
		"https://bücher.example/console/",
		"http://name.github.io/console/",
		"http://localhost:80/console/",
	} {
		t.Run(url+": serve refuses to start and touches nothing", func(t *testing.T) {
			builtWithPage(t, url)
			w := newServeWorld(t)
			var out strings.Builder
			rc := cmdServe(w.env, true, true, &out)
			want := `[ocserverd] FATAL: this server was built with OC_CONSOLE_PAGE_URL="` + url + `", which cannot be the console page's address: ` +
				"it must be https (http for localhost and 127.0.0.1), with the host in lowercase and no default port, query or fragment, and end in /\n"
			if rc != 1 || !strings.HasSuffix(out.String(), want) {
				t.Errorf("want 1 and %q, got %d %q", want, rc, out.String())
			}
			if got := w.entries(t); len(got) != 0 {
				t.Errorf("data folder: want it empty, got %v", got)
			}
		})
	}

	t.Run("an address stamped at link time is the one the server uses", func(t *testing.T) {
		bin := filepath.Join(t.TempDir(), "ocserverd")
		// Not a usable address, so that the server names it and stops.
		build := exec.Command("go", "build", "-ldflags=-X main.consolePageURL=https://name.github.io/stamped", "-o", bin, ".")
		if out, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build: %v\n%s", err, out)
		}
		w := newServeWorld(t)
		serve := exec.Command(bin, "serve")
		serve.Env = append(os.Environ(), envConfigPath+"="+w.env(envConfigPath), envDatabaseURL+"="+w.env(envDatabaseURL))
		out, err := serve.CombinedOutput()
		if err == nil || !strings.Contains(string(out), `built with OC_CONSOLE_PAGE_URL="https://name.github.io/stamped"`) {
			t.Errorf("serve: want it to refuse the stamped address, got %v\n%s", err, out)
		}
	})
}

func TestHandleChannelConsolePageApiChannelConsolePagePost(t *testing.T) {
	t.Run("the status and the answer show the setting as stored, and the settings API does not carry it", func(t *testing.T) {
		cs := newConsolePageStation(t)
		wantStatus := func(page string) {
			t.Helper()
			if code, body := channelCall(t, cs.browser, "GET", "/api/channel/status", cs.owner, ""); code != http.StatusOK || !strings.HasSuffix(body, `,"console_page":`+page+`}`) {
				t.Errorf("status: want it to end in %s, got %d %s", page, code, body)
			}
		}
		wantStatus(consolePageBody("false"))
		cs.save(t, "true")
		wantStatus(consolePageBody("true"))
		cs.save(t, "false")
		wantStatus(consolePageBody("false"))
		if code, body := channelCall(t, cs.browser, "GET", "/api/settings", cs.owner, ""); code != http.StatusOK || strings.Contains(body, "console_page") || strings.Contains(body, testPageOrigin) {
			t.Errorf("GET /api/settings: want 200 without the console page, got %d %s", code, body)
		}
		if code, body := channelCall(t, cs.browser, "PATCH", "/api/settings", cs.owner, `{"console_page":{"enabled":true}}`); code != http.StatusUnprocessableEntity {
			t.Errorf("PATCH /api/settings with console_page: want 422, got %d %s", code, body)
		}
	})

	t.Run("while enforce mode is off it cannot be turned on, and saving it off works", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		want := `{"error":{"code":"conflict","message":"the console page can be turned on only while enforce mode is on: turn enforce mode on first"}}`
		if code, body := channelCall(t, js.browser, "POST", consolePagePath, owner, `{"enabled":true}`); code != http.StatusConflict || strings.TrimSpace(body) != want {
			t.Errorf("on: want 409 %s, got %d %s", want, code, body)
		}
		if raw, err := js.dal.GetSetting(settingConsolePage); err != nil || raw != nil {
			t.Errorf("stored after the refusal: want nothing, got %v %v", raw, err)
		}
		if code, body := channelCall(t, js.browser, "POST", consolePagePath, owner, `{"enabled":false}`); code != http.StatusOK || body != consolePageBody("false") {
			t.Errorf("off: want 200, got %d %s", code, body)
		}
	})

	t.Run("owner only, and it takes the switch and nothing else", func(t *testing.T) {
		cs := newConsolePageStation(t)
		save := `{"enabled":true}`
		if code, body := channelCall(t, cs.browser, "POST", consolePagePath, cs.putAdminAgent(t, "a-admin"), save); code != http.StatusForbidden || body != ownerOnlyBody {
			t.Errorf("admin agent: want 403 %s, got %d %s", ownerOnlyBody, code, body)
		}
		if code, body := channelCall(t, cs.browser, "POST", consolePagePath, "", save); code != http.StatusUnauthorized {
			t.Errorf("anonymous: want 401, got %d %s", code, body)
		}
		for _, body := range []string{`{}`, `{"enabled":true,"url":"` + testPageURL + `"}`, `{"enabled":true,"url":"` + otherPageURL + `"}`} {
			if code, got := channelCall(t, cs.browser, "POST", consolePagePath, cs.owner, body); code != http.StatusUnprocessableEntity {
				t.Errorf("%s: want 422, got %d %s", body, code, got)
			}
		}
		if raw, err := cs.dal.GetSetting(settingConsolePage); err != nil || raw != nil {
			t.Errorf("stored afterwards: want nothing, got %v %v", raw, err)
		}
	})

	t.Run("turned off: the browsers that joined from it are cut off, event streams included, and nobody else", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		fromPage := cs.joinFrom(t, testPageOrigin, 0x41)
		fromStation := cs.joinFrom(t, cs.srv.URL, 0x42)
		fromElsewhere := cs.joinFrom(t, "https://proxied-station.example", 0x43)
		// The page's browser registers a second key through the channel.
		added := cs.registerThrough(t, 0x41, 0x44)
		byOwnBrowser := cs.registerThrough(t, 0x21, 0x45)

		pageStream, addedStream := cs.stream(t, 0x41), cs.stream(t, 0x44)
		stationStream, ownStream := cs.stream(t, 0x42), cs.stream(t, 0x21)
		boxStream := cs.boxStream(t)

		cs.save(t, "true")
		wantStreamStaysOpen(t, pageStream, "the page's browser after a save that changes nothing")
		wantKeyStatus(t, cs.dal, fromPage, channelKeyStatusActive)

		cs.save(t, "false")
		pageStream.awaitClose(t, time.Second)
		addedStream.awaitClose(t, time.Second)
		for _, id := range []string{fromPage, added} {
			wantKeyStatus(t, cs.dal, id, channelKeyStatusRevoked)
		}
		for _, id := range []string{fromStation, fromElsewhere, byOwnBrowser, cs.browserKeyID, cs.boxKeyID} {
			wantKeyStatus(t, cs.dal, id, channelKeyStatusActive)
		}
		if raw, err := cs.dal.GetSetting(settingConsolePageKeys); err != nil || raw != nil {
			t.Errorf("recorded keys afterwards: want none, got %v %v", raw, err)
		}
		wantStreamStaysOpen(t, stationStream, "a browser that joined at the station's address")
		wantStreamStaysOpen(t, ownStream, "the Owner's browser")
		wantStreamStaysOpen(t, boxStream, "a machine")
	})

	t.Run("with the station's own address as the page, a browser that joined there is not cut off when it is turned off", func(t *testing.T) {
		cs := newConsolePageStation(t)
		builtWithPage(t, cs.srv.URL+"/")
		cs.save(t, "true")
		id := cs.joinFrom(t, cs.srv.URL, 0x42)
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, id, channelKeyStatusActive)
	})

	t.Run("a browser that joined from the page gets the answer to its own call, and is cut off right after", func(t *testing.T) {
		eachChannelProtocol(t, func(t *testing.T, _ string, offer func(*tls.Config) *tls.Config) {
			cs := newConsolePageStation(t)
			cs.save(t, "true")
			id := cs.joinFrom(t, testPageOrigin, 0x41)
			c, _ := channelTestClient(t, cs.srv.URL, offer(channelTLSConfig(t, testEd25519Key(0x41), cs.api.channelID.spki)))
			c.Timeout = 0
			stream := openEventStream(t, c, "https://station/api/events", cs.owner)
			if code, body := channelCall(t, c, "POST", consolePagePath, cs.owner, `{"enabled":false}`); code != http.StatusOK || body != consolePageBody("false") {
				t.Fatalf("turning it off from the page: want 200, got %d %s", code, body)
			}
			wantKeyStatus(t, cs.dal, id, channelKeyStatusRevoked)
			if resp, body, err := channelDo(t, c, "GET", "/api/auth/status", ""); err == nil && resp.StatusCode != http.StatusForbidden {
				t.Errorf("its next request: want it refused, got %d %s", resp.StatusCode, body)
			}
			stream.awaitClose(t, 4*time.Second)
		})
	})
}

func TestConsolePageJoinRacingItsTurnOff(t *testing.T) {
	refused := `{"error":{"code":"conflict","message":"the join did not complete: the console page was turned off meanwhile"}}`
	t.Run("turned off between start and finish: no key is stored", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		spki := testBrowserKeySPKI(t, 0x41)
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", spki, relay{origin: testPageOrigin, beforeFinish: func() { cs.save(t, "false") }})
		if r.stage != "finish" || r.status != http.StatusConflict || strings.TrimSpace(r.body) != refused {
			t.Errorf("want finish 409 %s, got %s %d %s", refused, r.stage, r.status, r.body)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
	})

	t.Run("off and on again between start and finish: the key is recorded", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, 0x41), relay{origin: testPageOrigin, beforeFinish: func() {
			cs.save(t, "false")
			cs.save(t, "true")
		}})
		if r.stage != "ok" {
			t.Fatalf("join: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, r.reply.KeyID, channelKeyStatusRevoked)
	})

	t.Run("a key registered through the channel by a page key revoked meanwhile is not stored", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		peer := cs.joinFrom(t, testPageOrigin, 0x41)
		cs.save(t, "false")
		spki := testBrowserKeySPKI(t, 0x44)
		_, _, _, err := cs.dal.registerBrowserChannelKey(spki, "late", nowSecs(), browserKeySource{peerKeyID: peer})
		var refusal channelKeyRefusal
		if !errors.As(err, &refusal) || err.Error() != "client key "+peer+" is revoked" {
			t.Errorf("want the peer refused as revoked, got %v", err)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
	})

	t.Run("a key registered with the page's sign-in after its key was revoked is not stored", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		page := cs.joinFrom(t, testPageOrigin, 0x41)
		cs.save(t, "false")
		spki := testBrowserKeySPKI(t, 0x44)
		_, _, _, err := cs.dal.registerBrowserChannelKey(spki, "late", nowSecs(), browserKeySource{peerKeyID: cs.boxKeyID, tokenKeyID: page})
		var refusal channelKeyRefusal
		if !errors.As(err, &refusal) || err.Error() != "client key "+page+" is revoked" {
			t.Errorf("want the sign-in's key refused as revoked, got %v", err)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
	})

	for name, turnOff := range map[string]func(cs consolePageStation) error{
		"turned off in the console": func(cs consolePageStation) error {
			_, err := cs.api.changeConsolePage(false)
			return err
		},
		"enforce mode turned off on the host": func(cs consolePageStation) error {
			_, err := disableChannelEnforce(cs.dal)
			return err
		},
	} {
		t.Run(name+" while the page signs in: the sign-in it gets is refused", func(t *testing.T) {
			cs := newConsolePageStation(t)
			// Follows the host only later, which would close the page's connection
			// before the answer arrives.
			cs.api.channelEnforce.recheck = time.Hour
			var armed atomic.Bool
			lookUp := cs.api.channel.lookUpKey
			cs.api.channel.lookUpKey = func(spki []byte) (*ChannelClientKey, error) {
				k, err := lookUp(spki)
				if armed.CompareAndSwap(true, false) {
					if err := turnOff(cs); err != nil {
						t.Error(err)
					}
				}
				return k, err
			}
			cs.save(t, "true")
			_, token := cs.signInFrom(t, testPageOrigin, 0x41)
			page := cs.channelClientFor(t, 0x41)
			// The first request of a connection is looked up twice, the next ones once.
			cs.wantSignIn(t, "before", page, token, true)
			armed.Store(true)
			late := signIn(t, page, "")
			cs.wantSignIn(t, "the late sign-in", cs.browser, late, false)
			cs.wantSignIn(t, "the station's own browser", cs.browser, cs.owner, true)
		})
	}

	t.Run("a save from the page let in before its key was revoked does not turn the page on again", func(t *testing.T) {
		cs := newConsolePageStation(t)
		var turnOff atomic.Bool
		lookUp := cs.api.channel.lookUpKey
		cs.api.channel.lookUpKey = func(spki []byte) (*ChannelClientKey, error) {
			k, err := lookUp(spki)
			if turnOff.CompareAndSwap(true, false) {
				if _, err := cs.api.changeConsolePage(false); err != nil {
					t.Error(err)
				}
			}
			return k, err
		}
		cs.save(t, "true")
		id := cs.joinFrom(t, testPageOrigin, 0x41)
		page := cs.channelClientFor(t, 0x41)
		// The first request of a connection is looked up twice, the next ones once.
		if code, body := channelCall(t, page, "GET", "/api/channel/status", cs.owner, ""); code != http.StatusOK {
			t.Fatalf("status from the page: want 200, got %d %s", code, body)
		}
		turnOff.Store(true)
		want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + id + ` is revoked"}}`
		if code, body := channelCall(t, page, "POST", consolePagePath, cs.owner, `{"enabled":true}`); code != http.StatusForbidden || strings.TrimSpace(body) != want {
			t.Errorf("want 403 %s, got %d %s", want, code, body)
		}
		if got, err := readConsolePage(cs.dal.rdb); err != nil || got.Enabled {
			t.Errorf("the page afterwards: want it off, got %+v %v", got, err)
		}
	})

	t.Run("a save with the page's sign-in through another key, let in before its key was revoked, does not turn the page on again", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		id, token := cs.signInFrom(t, testPageOrigin, 0x41)
		cs.save(t, "false")
		// Straight to the handler: the auth gate had let the request in.
		req := httptest.NewRequest("POST", consolePagePath, strings.NewReader(`{"enabled":true}`))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		cs.api.HandleChannelConsolePageApiChannelConsolePagePost(rec, req)
		want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + id + ` is revoked"}}`
		if rec.Code != http.StatusForbidden || strings.TrimSpace(rec.Body.String()) != want {
			t.Errorf("want 403 %s, got %d %s", want, rec.Code, rec.Body)
		}
		if got, err := readConsolePage(cs.dal.rdb); err != nil || got.Enabled {
			t.Errorf("the page afterwards: want it off, got %+v %v", got, err)
		}
	})

	t.Run("at the same moment: whichever commits first, no page key is left active", func(t *testing.T) {
		cs := newConsolePageStation(t)
		for i := range 40 {
			if _, err := cs.dal.changeConsolePage(true); err != nil {
				t.Fatal(err)
			}
			spki := testBrowserKeySPKI(t, byte(0x60+i))
			done := make(chan error)
			go func() {
				_, _, _, err := cs.dal.registerBrowserChannelKey(spki, "racer", nowSecs(), browserKeySource{consolePageOrigin: testPageOrigin})
				done <- err
			}()
			if _, err := cs.dal.changeConsolePage(false); err != nil {
				t.Fatal(err)
			}
			if err := <-done; err != nil && !errors.Is(err, errConsolePageJoinRefused) {
				t.Fatal(err)
			}
			if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || (k != nil && k.Status != channelKeyStatusRevoked) {
				t.Fatalf("round %d: a page key outlived the turn-off: %+v %v", i, k, err)
			}
		}
	})
}

// restart runs serve on the station's database up to a port that is taken, and
// returns what it printed about the console page.
func (cs consolePageStation) restart(t *testing.T) string {
	t.Helper()
	env := envOf(map[string]string{envConfigPath: newServeWorld(t).env(envConfigPath), envDatabaseURL: "sqlite:///" + cs.dbPath})
	var out strings.Builder
	if rc := cmdServe(env, true, true, &out); rc != 1 || !strings.Contains(out.String(), "already in use") {
		t.Fatalf("cmdServe returned %d, want the held-port refusal; output:\n%s", rc, out.String())
	}
	var about string
	for _, line := range strings.SplitAfter(out.String(), "\n") {
		if strings.Contains(line, "console page is") {
			about += line
		}
	}
	return about
}

func TestServeLeavesAnEarlierConsolePage(t *testing.T) {
	if serveTestRanInChild(t) {
		return
	}
	wantStored := func(t *testing.T, cs consolePageStation, want string) {
		t.Helper()
		if raw, err := cs.dal.GetSetting(settingConsolePage); err != nil || raw == nil || *raw != want {
			t.Errorf("stored page: want %s, got %v %v", want, raw, err)
		}
	}

	t.Run("the page is on: the browsers that joined from the earlier one are cut off and nobody else, and the official one can be used", func(t *testing.T) {
		cs := newConsolePageStation(t)
		var earlier, earlierToken, station string
		t.Run("in an earlier version with a page of its own", func(t *testing.T) {
			builtWithPage(t, otherPageURL)
			cs.save(t, "true")
			earlier, earlierToken = cs.signInFrom(t, otherPageOrigin, 0x41)
			station = cs.joinFrom(t, cs.srv.URL, 0x42)
			wantStored(t, cs, `{"enabled":true,"url":"https://name.github.io/console/"}`)
		})

		want := "[ocserverd] the console page is now https://pkyosx.github.io/OffiCraft/ instead of https://name.github.io/console/: " +
			"the 1 browser key(s) that joined from the earlier page are revoked, which signs those browsers out\n"
		if got := cs.restart(t); got != want {
			t.Errorf("printed: want %q, got %q", want, got)
		}
		wantStored(t, cs, `{"enabled":true,"url":"https://pkyosx.github.io/OffiCraft/"}`)
		wantKeyStatus(t, cs.dal, earlier, channelKeyStatusRevoked)
		cs.wantSignIn(t, "the earlier page's browser", cs.browser, earlierToken, false)
		for _, id := range []string{station, cs.browserKeyID, cs.boxKeyID} {
			wantKeyStatus(t, cs.dal, id, channelKeyStatusActive)
		}
		if raw, err := cs.dal.GetSetting(settingConsolePageKeys); err != nil || raw != nil {
			t.Errorf("recorded keys afterwards: want none, got %v %v", raw, err)
		}

		official := cs.joinFrom(t, testPageOrigin, 0x43)
		if got := cs.restart(t); got != "" {
			t.Errorf("printed at the next start: want nothing, got %q", got)
		}
		wantKeyStatus(t, cs.dal, official, channelKeyStatusActive)
	})

	for _, tt := range []struct{ name, stored, after string }{
		{"the page is off: it stays off", `{"enabled":false,"url":"https://name.github.io/console/"}`, `{"enabled":false,"url":"https://pkyosx.github.io/OffiCraft/"}`},
		{"a damaged setting is left for the next save", `{"enabled":tr`, `{"enabled":tr`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			cs := newConsolePageStation(t)
			if err := cs.dal.PutSetting(settingConsolePage, tt.stored); err != nil {
				t.Fatal(err)
			}
			cs.restart(t)
			wantStored(t, cs, tt.after)
		})
	}
}

func TestHostChannelEnforceOffTurnsTheConsolePageOff(t *testing.T) {
	const (
		pageOffLine = "[ocserverd] channel-enforce: the console page https://pkyosx.github.io/OffiCraft/ is turned off too, and the 1 browser key(s) that joined from it are revoked, which signs those browsers out; " +
			"browsers that joined at the station's own address keep their keys and stay signed in\n"
		pageDamagedLine = "[ocserverd] WARN: the console page setting (transport.console_page) was damaged; the page is now off\n"
		keysDamagedLine = "[ocserverd] WARN: the list of the browser keys that joined from the console page (transport.console_page_keys) was damaged: " +
			"only the keys still readable in it were revoked. To be sure that no other one is left, run `ocserverd channel-browser-reset`, which revokes every browser's key\n"
	)

	t.Run("the page's keys are revoked and, with no request reaching the server, their streams end; the others stay", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.api.channelEnforce.recheck = channelEnforceRecheck
		cs.save(t, "true")
		id := cs.joinFrom(t, testPageOrigin, 0x41)
		stationID := cs.joinFrom(t, cs.srv.URL, 0x42)
		pageStream, stationStream := cs.stream(t, 0x41), cs.stream(t, 0x42)
		boxStream := cs.boxStream(t)

		if out, want := cs.hostCLI(t, "off"), cliOffOutput+pageOffLine; out != want {
			t.Fatalf("channel-enforce off: want %q, got %q", want, out)
		}
		wantKeyStatus(t, cs.dal, id, channelKeyStatusRevoked)
		if raw, err := cs.dal.GetSetting(settingConsolePage); err != nil || raw == nil || *raw != `{"enabled":false,"url":"https://pkyosx.github.io/OffiCraft/"}` {
			t.Errorf("stored page: want it off with its address kept, got %v %v", raw, err)
		}
		pageStream.awaitClose(t, 5*time.Second)
		wantStreamStaysOpen(t, stationStream, "a browser that joined at the station's address")
		wantStreamStaysOpen(t, boxStream, "a machine")
		wantKeyStatus(t, cs.dal, stationID, channelKeyStatusActive)
		wantKeyStatus(t, cs.dal, cs.boxKeyID, channelKeyStatusActive)
	})

	t.Run("off and on again before the server looks: the streams end all the same", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.api.channelEnforce.recheck = channelEnforceRecheck
		cs.save(t, "true")
		cs.joinFrom(t, testPageOrigin, 0x41)
		pageStream := cs.stream(t, 0x41)
		cs.hostCLI(t, "off")
		cs.hostCLI(t, "on")
		pageStream.awaitClose(t, 5*time.Second)
	})

	for _, tt := range []struct {
		name   string
		before func(t *testing.T, cs consolePageStation)
		out    string
		page   string
	}{
		{"with the page on", func(*testing.T, consolePageStation) {}, cliOffOutput + pageOffLine, testPageURL},
		{"with the page turned off in the console before", func(t *testing.T, cs consolePageStation) { cs.save(t, "false") }, cliOffOutput, testPageURL},
		{"with another page's address stored by an earlier version", func(t *testing.T, cs consolePageStation) {
			if err := cs.dal.PutSetting(settingConsolePage, `{"enabled":true,"url":"`+otherPageURL+`"}`); err != nil {
				t.Fatal(err)
			}
		}, cliOffOutput + strings.Replace(pageOffLine, testPageURL, otherPageURL, 1), otherPageURL},
	} {
		t.Run(tt.name+": on direct connections the page's sign-in is refused, and everybody else stays signed in", func(t *testing.T) {
			cs := newConsolePageStation(t)
			cs.save(t, "true")
			_, page := cs.signInFrom(t, testPageOrigin, 0x41)
			_, station := cs.signInFrom(t, cs.srv.URL, 0x42)
			tt.before(t, cs)
			others := cs.otherSignIns(t)
			others["a browser that joined at the station's address"] = station
			if out := cs.hostCLI(t, "off"); out != tt.out {
				t.Errorf("channel-enforce off: want %q, got %q", tt.out, out)
			}
			if raw, err := cs.dal.GetSetting(settingConsolePage); err != nil || raw == nil || *raw != `{"enabled":false,"url":"`+tt.page+`"}` {
				t.Errorf("stored page: want %s off, got %v %v", tt.page, raw, err)
			}

			// What a page elsewhere can send without a preflight.
			resp, err := http.Post(cs.srv.URL+consolePagePath+"?token="+page, "text/plain", strings.NewReader(`{"enabled":true}`))
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusUnauthorized {
				t.Errorf("a direct call with the page's sign-in: want 401, got %d", resp.StatusCode)
			}
			if code, body := cs.call(t, "GET", "/api/members", page); code != http.StatusUnauthorized || body != invalidTokenBody {
				t.Errorf("a direct read with the page's sign-in: want 401 %s, got %d %s", invalidTokenBody, code, body)
			}
			for who, token := range others {
				if code, body := cs.call(t, "GET", "/api/members", token); code != http.StatusOK {
					t.Errorf("%s: want 200, got %d %s", who, code, body)
				}
			}
		})
	}

	for _, tt := range []struct {
		name, page string
		keys       func(fromPage string) string
		out        string
	}{
		{"a damaged page setting", `{"enabled":tr`, func(id string) string { return `["` + id + `"]` }, cliOffOutput + pageDamagedLine +
			"[ocserverd] channel-enforce: the 1 browser key(s) that joined from the console page are revoked, which signs those browsers out; browsers that joined at the station's own address keep their keys and stay signed in\n"},
		{"a damaged key list", `{"enabled":true,"url":"` + testPageURL + `"}`, func(id string) string { return `["` + id + `","ck-12` }, cliOffOutput + pageOffLine + keysDamagedLine},
	} {
		t.Run(tt.name+" does not stop it, and the keys still readable are revoked", func(t *testing.T) {
			cs := newConsolePageStation(t)
			cs.save(t, "true")
			fromPage := cs.joinFrom(t, testPageOrigin, 0x41)
			for k, v := range map[string]string{settingConsolePage: tt.page, settingConsolePageKeys: tt.keys(fromPage)} {
				if err := cs.dal.PutSetting(k, v); err != nil {
					t.Fatal(err)
				}
			}
			if out := cs.hostCLI(t, "off"); out != tt.out {
				t.Errorf("channel-enforce off: want %q, got %q", tt.out, out)
			}
			wantKeyStatus(t, cs.dal, fromPage, channelKeyStatusRevoked)
			wantKeyStatus(t, cs.dal, cs.browserKeyID, channelKeyStatusActive)
			if code, body := cs.call(t, "GET", "/api/version", ""); code != http.StatusOK {
				t.Errorf("direct: want 200, got %d %s", code, body)
			}
			if page, err := readConsolePage(cs.dal.rdb); err != nil || page.Enabled {
				t.Errorf("the page afterwards: want it off, got %+v %v", page, err)
			}
			if ids, err := readConsolePageKeys(cs.dal.rdb); err != nil || ids != nil {
				t.Errorf("the key list afterwards: want none, got %v %v", ids, err)
			}
		})
	}
}

func TestConsolePageDamagedSettings(t *testing.T) {
	t.Run("a damaged page setting is shown as off, and saving replaces it and cuts off the browsers that joined before", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		fromPage := cs.joinFrom(t, testPageOrigin, 0x41)
		if err := cs.dal.PutSetting(settingConsolePage, `{"enabled":true,"url":5}`); err != nil {
			t.Fatal(err)
		}
		if code, body := channelCall(t, cs.browser, "GET", "/api/channel/status", cs.owner, ""); code != http.StatusOK || !strings.HasSuffix(body, `,`+consolePageNeverSet+`}`) {
			t.Errorf("status: want 200 ending in %s, got %d %s", consolePageNeverSet, code, body)
		}
		// The same values as a page that was never set: still a change.
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, fromPage, channelKeyStatusRevoked)
		if raw, err := cs.dal.GetSetting(settingConsolePage); err != nil || raw == nil || *raw != `{"enabled":false,"url":"https://pkyosx.github.io/OffiCraft/"}` {
			t.Errorf("stored page: got %v %v", raw, err)
		}
	})

	t.Run("a damaged key list does not stop the station's own browsers, and turning the page off revokes what is readable", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		fromPage := cs.joinFrom(t, testPageOrigin, 0x41)
		if err := cs.dal.PutSetting(settingConsolePageKeys, `["`+fromPage+`"`); err != nil {
			t.Fatal(err)
		}
		// Starting a new list would leave the browsers on the damaged one active.
		if _, _, _, err := cs.dal.registerBrowserChannelKey(testBrowserKeySPKI(t, 0x46), "late", nowSecs(), browserKeySource{consolePageOrigin: testPageOrigin}); !isUnreadableSetting(err) {
			t.Errorf("a join from the page: want it refused over the damaged list, got %v", err)
		}
		byOwnBrowser := cs.registerThrough(t, 0x21, 0x45)
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, fromPage, channelKeyStatusRevoked)
		wantKeyStatus(t, cs.dal, byOwnBrowser, channelKeyStatusActive)
		wantKeyStatus(t, cs.dal, cs.browserKeyID, channelKeyStatusActive)
	})
}

func TestConsolePageKeyWatch(t *testing.T) {
	newWatch := func(t *testing.T) (*consolePageKeyWatch, chan []string) {
		closed := make(chan []string, 4)
		return &consolePageKeyWatch{dal: newAPITestDAL(t), known: map[string]bool{}, closeConns: func(ids []string) { closed <- ids }}, closed
	}

	t.Run("a request does not wait for a change that is still waiting for the database", func(t *testing.T) {
		k, _ := newWatch(t)
		holding, release := make(chan struct{}), make(chan struct{})
		changed := make(chan struct{})
		go func() {
			defer close(changed)
			_, _ = k.change(func() ([]string, error) { close(holding); <-release; return nil, nil })
		}()
		<-holding
		synced := make(chan struct{})
		go func() { k.sync(); close(synced) }()
		select {
		case <-synced:
		case <-time.After(5 * time.Second):
			t.Error("sync waited for the change")
		}
		close(release)
		<-changed
		<-synced
	})

	t.Run("keys this process revoked are not closed as the host's: the connection carrying the answer may be theirs", func(t *testing.T) {
		k, closed := newWatch(t)
		if err := k.add(func() (string, error) { return "ck-page", nil }); err != nil {
			t.Fatal(err)
		}
		if _, err := k.change(func() ([]string, error) { return []string{"ck-page"}, nil }); err != nil {
			t.Fatal(err)
		}
		if err := k.add(func() (string, error) { return "ck-host", nil }); err != nil {
			t.Fatal(err)
		}
		k.sync()
		if got := <-closed; !reflect.DeepEqual(got, []string{"ck-host"}) {
			t.Errorf("closed: want only the key the host took off the list, got %v", got)
		}
	})
}

const (
	passkeyRegisterFromPageMsg = "a passkey cannot be added from a browser that joined from the console page on another web address: open the station at its own address to add one"
	passkeyPageOffMsg          = "a passkey cannot be used from the console page while that page is turned off"
	// Read by its browser as passkeyJoinTestOrigin.
	passkeyTestPageURL = passkeyJoinTestOrigin + "/console/"
)

// registerPasskeyThrough registers a at host with the browser clients begin and
// finish, and answers the first refusal, or 200.
func (cs consolePageStation) registerPasskeyThrough(t *testing.T, begin, finish *http.Client, a *softPasskey) (int, map[string]any) {
	t.Helper()
	code, begun := callAt(t, begin, passkeyJoinTestHost, "POST", "/api/auth/passkeys/register/begin", cs.owner, enforceTestPasswordBody)
	if code != http.StatusOK {
		return code, begun
	}
	options, _ := begun["options"].(map[string]any)
	return callAt(t, finish, passkeyJoinTestHost, "POST", "/api/auth/passkeys/register/finish", cs.owner,
		string(softJSON(t, map[string]any{"ceremony_id": begun["ceremony_id"], "credential": a.create(t, options, passkeyJoinTestOrigin), "name": "test key"})))
}

// openedFrom is a client whose WebSocket request carries origin and host.
func openedFrom(st enforceStack, conf *tls.Config, origin, host string) *http.Client {
	return &http.Client{Timeout: time.Minute, Transport: &http.Transport{DisableKeepAlives: true,
		DialTLSContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(st.srv.URL, "http")+"/api/channel",
				&websocket.DialOptions{Host: host, HTTPHeader: http.Header{"Origin": {origin}}})
			if err != nil {
				return nil, err
			}
			tc := tls.Client(websocket.NetConn(context.Background(), c, websocket.MessageBinary), conf)
			return tc, tc.HandshakeContext(ctx)
		}}}
}

func pageJoiner(t *testing.T, st enforceStack, origin, host string) passkeyJoiner {
	t.Helper()
	return newPasskeyJoiner(t, st).connectingFrom(t, st, origin, host)
}

func (j passkeyJoiner) connectingFrom(t *testing.T, st enforceStack, origin, host string) passkeyJoiner {
	t.Helper()
	conf := channelTLSConfig(t, j.key, st.api.channelID.spki)
	conf.NextProtos = []string{shared.ChannelJoinALPN}
	j.c = openedFrom(st, conf, origin, host)
	return j
}

// passkeySignIn signs in through c, the browser signing at origin; between runs
// after begin.
func passkeySignIn(t *testing.T, c *http.Client, a *softPasskey, origin string, between func()) (int, map[string]any) {
	t.Helper()
	code, begun := callAt(t, c, passkeyJoinTestHost, "POST", "/api/auth/passkey-login/begin", "", "")
	if code != http.StatusOK {
		return code, begun
	}
	if between != nil {
		between()
	}
	options, _ := begun["options"].(map[string]any)
	return callAt(t, c, passkeyJoinTestHost, "POST", "/api/auth/passkey-login/finish", "",
		string(softJSON(t, map[string]any{"ceremony_id": begun["ceremony_id"], "credential": a.get(t, options, origin)})))
}

func (cs consolePageStation) ownPasskey(t *testing.T) *softPasskey {
	t.Helper()
	a := newSoftPasskey(t, "own")
	if code, data := cs.registerPasskeyThrough(t, cs.browser, cs.browser, a); code != http.StatusOK {
		t.Fatalf("register a passkey: %d %v", code, data)
	}
	return a
}

func TestHandleWebauthnRelatedOriginsWellKnownWebauthnGet(t *testing.T) {
	const none = `{"error":{"code":"not_found","message":"no other origin may use this station's passkeys"}}`
	cs := newConsolePageStation(t)
	want := func(when string, wantCode int, wantBody string) {
		t.Helper()
		resp, err := http.Get(cs.srv.URL + "/.well-known/webauthn")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != wantCode || string(body) != wantBody {
			t.Errorf("%s: want %d %s, got %d %s", when, wantCode, wantBody, resp.StatusCode, body)
		}
		if ct, cc := resp.Header.Get("Content-Type"), resp.Header.Get("Cache-Control"); ct != "application/json" || cc != "no-store" {
			t.Errorf("%s: want application/json and no-store, got %q and %q", when, ct, cc)
		}
	}
	want("page never set", http.StatusNotFound, none)
	cs.save(t, "true")
	want("page on", http.StatusOK, `{"origins":["https://pkyosx.github.io"]}`)
	cs.save(t, "false")
	want("page off", http.StatusNotFound, none)
	cs.save(t, "true")
	if err := cs.dal.PutSetting(settingChannelEnforce, "false"); err != nil {
		t.Fatal(err)
	}
	want("enforce mode off", http.StatusNotFound, none)
	if err := cs.dal.PutSetting(settingConsolePage, "damaged"); err != nil {
		t.Fatal(err)
	}
	want("damaged page setting", http.StatusNotFound, none)
}

func TestConsolePagePasskeys(t *testing.T) {
	t.Run("a browser that joined from the page cannot add a passkey, in either step; the station's own browser can", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		cs.joinFrom(t, testPageOrigin, 0x41)
		page := cs.channelClientFor(t, 0x41)
		for step, clients := range map[string][2]*http.Client{"begin": {page, cs.browser}, "finish": {cs.browser, page}} {
			code, data := cs.registerPasskeyThrough(t, clients[0], clients[1], newSoftPasskey(t, step))
			if code != http.StatusForbidden {
				t.Fatalf("%s: want 403, got %d %v", step, code, data)
			}
			apiWantError(t, data, "forbidden", passkeyRegisterFromPageMsg)
		}
		if rows, err := cs.dal.ListPasskeys(); err != nil || len(rows) != 0 {
			t.Errorf("stored passkeys: want none, got %+v %v", rows, err)
		}
		if code, data := cs.registerPasskeyThrough(t, cs.browser, cs.browser, newSoftPasskey(t, "own")); code != http.StatusOK {
			t.Errorf("the station's own browser: want 200, got %d %v", code, data)
		}
	})

	t.Run("the page's sign-in cannot add a passkey through another key either", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		id, token := cs.signInFrom(t, testPageOrigin, 0x41)
		code, data := callAt(t, cs.browser, passkeyJoinTestHost, "POST", "/api/auth/passkeys/register/begin", token, enforceTestPasswordBody)
		if code != http.StatusForbidden {
			t.Fatalf("want 403, got %d %v", code, data)
		}
		apiWantError(t, data, "forbidden", passkeyRegisterFromPageMsg)

		cs.save(t, "false")
		err := cs.dal.inTx(func(tx *writeTx) error {
			return refusePasskeyFromConsolePageOn(tx, browserKeySource{peerKeyID: cs.browserKeyID, tokenKeyID: id})
		})
		var refusal *txRefusal
		if want := "channel client key refused: client key " + id + " is revoked"; !errors.As(err, &refusal) || refusal.status != http.StatusForbidden || refusal.msg != want {
			t.Errorf("revoked during the call: want 403 %s, got %v", want, err)
		}
	})

	t.Run("a browser of the page revoked during the call stores no passkey", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		id := cs.joinFrom(t, testPageOrigin, 0x41)
		cs.save(t, "false")
		err := cs.dal.inTx(func(tx *writeTx) error { return refusePasskeyFromConsolePageOn(tx, browserKeySource{peerKeyID: id}) })
		var refusal *txRefusal
		if want := "channel client key refused: client key " + id + " is revoked"; !errors.As(err, &refusal) || refusal.status != http.StatusForbidden || refusal.msg != want {
			t.Errorf("want 403 %s, got %v", want, err)
		}
	})

	fromPage := func(t *testing.T, cs consolePageStation) passkeyJoiner {
		return pageJoiner(t, cs.enforceStack, testPageOrigin, passkeyJoinTestHost)
	}

	t.Run("the station's passkey joins from the page, and that browser goes with the page when it is turned off", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		cs.save(t, "true")
		j := fromPage(t, cs)
		id, options := j.begin(t)
		if options["rpId"] != "office.example.com" {
			t.Errorf("rpId: want the station's host, got %v", options["rpId"])
		}
		code, data := j.finish(t, id, a.get(t, options, testPageOrigin))
		keyID, _ := data["key_id"].(string)
		token, _ := data["token"].(string)
		if code != http.StatusOK || keyID == "" || token == "" {
			t.Fatalf("join: want 200 with a key and a token, got %d %v", code, data)
		}
		wantKeyStatus(t, cs.dal, keyID, channelKeyStatusActive)
		cs.wantSignIn(t, "while the page is on", cs.browser, token, true)
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, keyID, channelKeyStatusRevoked)
		cs.wantSignIn(t, "after it was turned off", cs.browser, token, false)
	})

	t.Run("a passkey join or sign-in begun on the page before it was turned off does not finish", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		cs.save(t, "true")
		j := fromPage(t, cs)
		id, options := j.begin(t)
		// A key that is not the page's: the page's own is refused by the gateway.
		cs.joinFrom(t, cs.srv.URL, 0x42)
		c := openedFrom(cs.enforceStack, channelTLSConfig(t, testEd25519Key(0x42), cs.api.channelID.spki), testPageOrigin, passkeyJoinTestHost)
		code, data := passkeySignIn(t, c, a, testPageOrigin, func() { cs.save(t, "false") })
		passkeyTestWantRefused(t, code, data)
		code, data = j.finish(t, id, a.get(t, options, testPageOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, cs.enforceStack, j.spki)
	})

	t.Run("the station's passkey signs in from the page", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		cs.save(t, "true")
		cs.joinFrom(t, testPageOrigin, 0x41)
		page := openedFrom(cs.enforceStack, channelTLSConfig(t, testEd25519Key(0x41), cs.api.channelID.spki), testPageOrigin, passkeyJoinTestHost)
		code, data := passkeySignIn(t, page, a, testPageOrigin, nil)
		token, _ := data["token"].(string)
		if code != http.StatusOK || token == "" {
			t.Fatalf("want 200 with a token, got %d %v", code, data)
		}
		cs.wantSignIn(t, "the page's sign-in", page, token, true)
	})

	t.Run("while the page is on, a passkey answer counts only at the origin its browser opened the channel from", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		cs.save(t, "true")
		cs.joinFrom(t, cs.srv.URL, 0x42)
		for _, tt := range []struct{ opened, signed string }{
			{passkeyJoinTestOrigin, testPageOrigin}, {testPageOrigin, passkeyJoinTestOrigin}, {"https://other.github.io", "https://other.github.io"},
		} {
			c := openedFrom(cs.enforceStack, channelTLSConfig(t, testEd25519Key(0x42), cs.api.channelID.spki), tt.opened, passkeyJoinTestHost)
			code, data := passkeySignIn(t, c, a, tt.signed, nil)
			passkeyTestWantRefused(t, code, data)
			j := pageJoiner(t, cs.enforceStack, tt.opened, passkeyJoinTestHost)
			id, options := j.begin(t)
			code, data = j.finish(t, id, a.get(t, options, tt.signed))
			passkeyJoinWantRefused(t, code, data)
			passkeyJoinWantNoKey(t, cs.enforceStack, j.spki)
		}
	})

	t.Run("a passkey join begun on the page does not finish on a connection of the station's own address, where its key would outlive the page", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		cs.save(t, "true")
		j := fromPage(t, cs)
		id, options := j.begin(t)
		code, data := j.connectingFrom(t, cs.enforceStack, passkeyJoinTestOrigin, passkeyJoinTestHost).finish(t, id, a.get(t, options, testPageOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, cs.enforceStack, j.spki)
	})

	t.Run("while the page is off, neither a join nor a sign-in with a passkey starts from it", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "false")
		cs.joinFrom(t, cs.srv.URL, 0x42)
		c := openedFrom(cs.enforceStack, channelTLSConfig(t, testEd25519Key(0x42), cs.api.channelID.spki), testPageOrigin, passkeyJoinTestHost)
		for path, client := range map[string]*http.Client{"/api/auth/passkey-login/begin": c, "/api/channel/join/passkey/start": fromPage(t, cs).c} {
			code, data := callAt(t, client, passkeyJoinTestHost, "POST", path, "", "")
			if code != http.StatusForbidden {
				t.Fatalf("%s: want 403, got %d %v", path, code, data)
			}
			apiWantError(t, data, "forbidden", passkeyPageOffMsg)
		}
	})

	t.Run("a passkey already registered at the page's address is a way in there only while the page is on, and a browser that joined with it goes with the page", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		joiner := func() passkeyJoiner {
			return pageJoiner(t, cs.enforceStack, passkeyJoinTestOrigin, "station.example")
		}
		builtWithPage(t, passkeyTestPageURL)
		cs.save(t, "true")
		code, data := joiner().join(t, a)
		keyID, _ := data["key_id"].(string)
		if code != http.StatusOK {
			t.Fatalf("while on: want 200, got %d %v", code, data)
		}
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, keyID, channelKeyStatusRevoked)
		for name, j := range map[string]passkeyJoiner{"the page named in Origin": joiner(), "no Origin": newPasskeyJoiner(t, cs.enforceStack)} {
			for _, host := range []string{passkeyJoinTestHost, "OFFICE.example.com:443"} {
				code, data := callAt(t, j.c, host, "POST", "/api/channel/join/passkey/start", "", "")
				if code != http.StatusForbidden {
					t.Fatalf("while off, %s, start at %s: want 403, got %d %v", name, host, code, data)
				}
				apiWantError(t, data, "forbidden", passkeyPageOffMsg)
			}
		}

		code, data = callAt(t, cs.browser, passkeyJoinTestHost, "POST", "/api/auth/passkey-login/begin", "", "")
		if code != http.StatusForbidden {
			t.Fatalf("while off, sign-in: want 403, got %d %v", code, data)
		}
		apiWantError(t, data, "forbidden", passkeyPageOffMsg)

		// Begun at the station's own address, which is the page's here too.
		j := pageJoiner(t, cs.enforceStack, passkeyJoinTestOrigin, passkeyJoinTestHost)
		id, options := j.begin(t)
		code, data = j.connectingFrom(t, cs.enforceStack, passkeyJoinTestOrigin, "station.example").finish(t, id, a.get(t, options, passkeyJoinTestOrigin))
		passkeyJoinWantRefused(t, code, data)
		passkeyJoinWantNoKey(t, cs.enforceStack, j.spki)
	})

	t.Run("at the station's own addresses a passkey joins whatever the page is", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := cs.ownPasskey(t)
		joinAt := func(when, host string) {
			t.Helper()
			j := pageJoiner(t, cs.enforceStack, passkeyJoinTestOrigin, host)
			if code, data := j.join(t, a); code != http.StatusOK {
				t.Errorf("%s: want 200, got %d %v", when, code, data)
			}
		}
		const rewritten = "127.0.0.1:7755"
		joinAt("page never set", passkeyJoinTestHost)
		for _, enabled := range []string{"true", "false"} {
			cs.save(t, enabled)
			joinAt("the page on: "+enabled, passkeyJoinTestHost)
			joinAt("behind a proxy that rewrites Host, the page on: "+enabled, rewritten)
		}
		builtWithPage(t, passkeyTestPageURL)
		for _, enabled := range []string{"true", "false"} {
			cs.save(t, enabled)
			joinAt("the page is this very address, "+enabled, passkeyJoinTestHost)
		}
		if err := cs.dal.PutSetting(settingConsolePage, "damaged"); err != nil {
			t.Fatal(err)
		}
		joinAt("damaged page setting", passkeyJoinTestHost)
	})

	t.Run("the status says that a passkey can join, to the page and at the station's own address", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		for _, origin := range []string{testPageOrigin, passkeyJoinTestOrigin} {
			req := httptest.NewRequest("GET", "/api/auth/status", nil)
			req.Host = passkeyJoinTestHost
			req.Header.Set("Origin", origin)
			rec := httptest.NewRecorder()
			cs.api.loopback.ServeHTTP(rec, req)
			if !strings.Contains(rec.Body.String(), `"passkey_join_available":true`) {
				t.Errorf("from %s: want passkey_join_available true, got %s", origin, rec.Body.String())
			}
		}
	})
}

func TestPasswordJoinThroughAConsolePageBrowser(t *testing.T) {
	newPage := func(t *testing.T) (consolePageStation, *http.Client, string) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		return cs, cs.channelClientFor(t, 0x41), cs.joinFrom(t, testPageOrigin, 0x41)
	}
	for _, tt := range []struct {
		name          string
		start, finish bool
	}{{"both steps", true, true}, {"the start alone", true, false}, {"the finish alone", false, true}} {
		t.Run(tt.name+" sent through the channel by the page's browser: the key goes with the page", func(t *testing.T) {
			cs, page, _ := newPage(t)
			rl := relay{}
			if tt.start {
				rl.startThrough = page
			}
			if tt.finish {
				rl.finishThrough = page
			}
			r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, 0x44), rl)
			if r.stage != "ok" {
				t.Fatalf("join: stopped at %s: %d %s", r.stage, r.status, r.body)
			}
			cs.save(t, "false")
			wantKeyStatus(t, cs.dal, r.reply.KeyID, channelKeyStatusRevoked)
		})
	}

	t.Run("started by the page's browser and finished directly after the page was turned off: refused, and no key is stored", func(t *testing.T) {
		cs, page, id := newPage(t)
		spki := testBrowserKeySPKI(t, 0x44)
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", spki, relay{startThrough: page, finishOrigin: testPageOrigin,
			beforeFinish: func() { cs.save(t, "false") }})
		want := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + id + ` is revoked"}}`
		if r.stage != "finish" || r.status != http.StatusForbidden || strings.TrimSpace(r.body) != want {
			t.Errorf("want finish 403 %s, got %s %d %s", want, r.stage, r.status, r.body)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
	})

	t.Run("only the finish comes from the page: the key goes with the page", func(t *testing.T) {
		cs, _, _ := newPage(t)
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, 0x44), relay{finishOrigin: testPageOrigin})
		if r.stage != "ok" {
			t.Fatalf("join: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, r.reply.KeyID, channelKeyStatusRevoked)
	})

	t.Run("a key that was already active and joins from the page goes with the page", func(t *testing.T) {
		cs, _, _ := newPage(t)
		first := cs.joinFrom(t, cs.srv.URL, 0x44)
		if again := cs.joinFrom(t, testPageOrigin, 0x44); again != first {
			t.Fatalf("the second join: want the same key %s, got %s", first, again)
		}
		cs.save(t, "false")
		wantKeyStatus(t, cs.dal, first, channelKeyStatusRevoked)
	})
}

func signIn(t *testing.T, through *http.Client, presenting string) string {
	t.Helper()
	code, body := channelCall(t, through, "POST", "/api/login", presenting, `{"password":"`+enforceTestPassword+`"}`)
	return tokenFromLogin(t, code, body)
}

// signInFrom is joinFrom, answering the owner token of the join too.
func (cs consolePageStation) signInFrom(t *testing.T, origin string, seed byte) (keyID, token string) {
	t.Helper()
	r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, seed), relay{origin: origin})
	if r.stage != "ok" {
		t.Fatalf("join from %q: stopped at %s: %d %s", origin, r.stage, r.status, r.body)
	}
	return r.reply.KeyID, r.reply.Token
}

func (cs consolePageStation) boxClient(t *testing.T) *http.Client {
	t.Helper()
	return channelClient(t, cs.srv.URL, testP256Key(t, 0x35), cs.api.channelID.spki)
}

// otherSignIns are the credentials that never saw the page.
func (cs consolePageStation) otherSignIns(t *testing.T) map[string]string {
	t.Helper()
	warden, err := cs.api.mintWardenToken(Member{ID: "m-box", Kind: KindWarden})
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{"the Owner's browser": cs.owner, "a member": cs.putAdminAgent(t, "a-admin"), "a machine": warden}
}

// wantSignIn reads through the channel with c, or directly when c is nil.
func (cs consolePageStation) wantSignIn(t *testing.T, whose string, c *http.Client, token string, accepted bool) {
	t.Helper()
	code, body := 0, ""
	if c == nil {
		code, body = cs.call(t, "GET", "/api/members", token)
	} else {
		code, body = channelCall(t, c, "GET", "/api/members", token, "")
	}
	switch {
	case accepted && code != http.StatusOK:
		t.Errorf("%s: want 200, got %d %s", whose, code, body)
	case !accepted && (code != http.StatusUnauthorized || body != invalidTokenBody):
		t.Errorf("%s: want 401 %s, got %d %s", whose, invalidTokenBody, code, body)
	}
}

func TestConsolePageSignInEndsWithItsKey(t *testing.T) {
	t.Run("after the page is turned off its sign-in cannot get back in through a machine's key", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		_, token := cs.signInFrom(t, testPageOrigin, 0x41)
		box := cs.boxClient(t)
		cs.wantSignIn(t, "through the machine while the page is on", box, token, true)
		cs.save(t, "false")

		cs.wantSignIn(t, "through the machine", box, token, false)
		if code, body, _ := registerBrowser(t, cs.joinedStation, box, token, 0x51); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("a new browser key: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(testBrowserKeySPKI(t, 0x51)); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
		if code, body := channelCall(t, box, "POST", consolePagePath, token, `{"enabled":true}`); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("turning the page on: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if page, err := readConsolePage(cs.dal.rdb); err != nil || page.Enabled {
			t.Errorf("the page afterwards: want it off, got %+v %v", page, err)
		}
	})

	changePassword := func(t *testing.T, c *http.Client, token string) string {
		t.Helper()
		code, body := channelCall(t, c, "POST", "/api/auth/change-password", token, `{"current_password":"`+enforceTestPassword+`","new_password":"another password"}`)
		return tokenFromLogin(t, code, body)
	}
	loginLink := func(t *testing.T, cs consolePageStation, c *http.Client, token string) string {
		t.Helper()
		code, body := channelCall(t, c, "POST", "/api/auth/login-link", token, `{"code":"`+apiTestLoginLink(t, cs.dal, time.Now().Unix())+`"}`)
		return tokenFromLogin(t, code, body)
	}
	tokenOf := func(t *testing.T, code int, data map[string]any) string {
		t.Helper()
		token, _ := data["token"].(string)
		if code != http.StatusOK || token == "" {
			t.Fatalf("want 200 with a token, got %d %v", code, data)
		}
		return token
	}
	newPasskey := func(t *testing.T, cs consolePageStation) *softPasskey {
		t.Helper()
		a := newSoftPasskey(t, "own")
		if code, data := cs.registerPasskeyThrough(t, cs.browser, cs.browser, a); code != http.StatusOK {
			t.Fatalf("register a passkey: %d %v", code, data)
		}
		return a
	}
	passkeyLogin := func(t *testing.T, cs consolePageStation, c *http.Client, token string) string {
		t.Helper()
		a := newPasskey(t, cs)
		_, begun := callAt(t, c, passkeyJoinTestHost, "POST", "/api/auth/passkey-login/begin", "", "")
		options, _ := begun["options"].(map[string]any)
		code, data := callAt(t, c, passkeyJoinTestHost, "POST", "/api/auth/passkey-login/finish", token,
			string(softJSON(t, map[string]any{"ceremony_id": begun["ceremony_id"], "credential": a.get(t, options, passkeyJoinTestOrigin)})))
		return tokenOf(t, code, data)
	}
	// issue asks for a new owner token through c, presenting token.
	for _, kind := range []struct {
		name        string
		needsSignIn bool
		issue       func(t *testing.T, cs consolePageStation, c *http.Client, token string) string
	}{
		{"password sign-in", false, func(t *testing.T, _ consolePageStation, c *http.Client, token string) string {
			return signIn(t, c, token)
		}},
		{"login link", false, loginLink},
		{"passkey sign-in", false, passkeyLogin},
		{"password change", true, func(t *testing.T, _ consolePageStation, c *http.Client, token string) string {
			return changePassword(t, c, token)
		}},
	} {
		for _, from := range []struct {
			name string
			// through and present choose the request's key and token.
			through func(cs consolePageStation, page *http.Client) *http.Client
			present func(cs consolePageStation, page string) string
			ends    bool
		}{
			{"by the page's browser", func(_ consolePageStation, page *http.Client) *http.Client { return page }, func(_ consolePageStation, page string) string {
				if kind.needsSignIn {
					return page
				}
				return ""
			}, true},
			{"with the page's sign-in through a machine's key", func(cs consolePageStation, _ *http.Client) *http.Client { return cs.boxClient(t) }, func(_ consolePageStation, page string) string { return page }, true},
			{"with the page's sign-in through the station's own browser", func(cs consolePageStation, _ *http.Client) *http.Client { return cs.browser }, func(_ consolePageStation, page string) string { return page }, true},
			{"by the station's own browser", func(cs consolePageStation, _ *http.Client) *http.Client { return cs.browser }, func(cs consolePageStation, _ string) string { return cs.owner }, false},
		} {
			t.Run(kind.name+" "+from.name, func(t *testing.T) {
				cs := newConsolePageStation(t)
				cs.save(t, "true")
				_, token := cs.signInFrom(t, testPageOrigin, 0x41)
				page := cs.channelClientFor(t, 0x41)
				issued := kind.issue(t, cs, from.through(cs, page), from.present(cs, token))
				cs.wantSignIn(t, "the new sign-in while the page is on", page, issued, true)
				if _, err := cs.api.changeConsolePage(false); err != nil {
					t.Fatal(err)
				}
				cs.wantSignIn(t, "the new sign-in after the page was turned off", cs.browser, issued, !from.ends)
			})
		}
	}

	t.Run("a passkey join with a key that is the page's", func(t *testing.T) {
		cs := newConsolePageStation(t)
		a := newPasskey(t, cs)
		cs.save(t, "true")
		cs.joinFrom(t, testPageOrigin, 0x41)
		tokens := map[byte]string{}
		for _, seed := range []byte{0x41, 0x42} {
			code, data := passkeyJoinerWith(t, cs.enforceStack, testEd25519Key(seed)).join(t, a)
			tokens[seed] = tokenOf(t, code, data)
			cs.wantSignIn(t, "while the page is on", cs.browser, tokens[seed], true)
		}
		cs.save(t, "false")
		cs.wantSignIn(t, "the page's key", cs.browser, tokens[0x41], false)
		cs.wantSignIn(t, "a key of the station's own address", cs.browser, tokens[0x42], true)
	})

	t.Run("a browser key registered with the page's sign-in through a machine or another browser goes with the page", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		_, token := cs.signInFrom(t, testPageOrigin, 0x41)
		var ids []string
		for seed, c := range map[byte]*http.Client{0x51: cs.boxClient(t), 0x52: cs.browser} {
			code, body, res := registerBrowser(t, cs.joinedStation, c, token, seed)
			if code != http.StatusOK {
				t.Fatalf("register: want 200, got %d %s", code, body)
			}
			ids = append(ids, res.KeyID)
		}
		cs.save(t, "false")
		for _, id := range ids {
			wantKeyStatus(t, cs.dal, id, channelKeyStatusRevoked)
		}
	})

	for name, turnOff := range map[string]func(t *testing.T, cs consolePageStation){
		"in the console": func(t *testing.T, cs consolePageStation) { cs.save(t, "false") },
		"on the host":    func(t *testing.T, cs consolePageStation) { cs.hostCLI(t, "off") },
	} {
		t.Run("event streams it opened through other keys end when the page is turned off "+name, func(t *testing.T) {
			cs := newConsolePageStation(t)
			cs.save(t, "true")
			_, token := cs.signInFrom(t, testPageOrigin, 0x41)
			throughBox := openEventStream(t, machineStreamClient(t, cs.srv.URL, testP256Key(t, 0x35), cs.api.channelID.spki), "https://station/api/events", token)
			throughBrowser := openEventStream(t, channelStreamClient(t, cs.srv.URL, 0x21, cs.api.channelID.spki), "https://station/api/events", token)
			own := cs.stream(t, 0x21)
			wantStreamStaysOpen(t, throughBox, "the page's sign-in while the page is on")
			turnOff(t, cs)
			throughBox.awaitClose(t, 5*time.Second)
			throughBrowser.awaitClose(t, 5*time.Second)
			wantStreamStaysOpen(t, own, "the Owner's browser")
		})
	}

	// survivor leaves enforce mode off with one page key the damaged list hid.
	survivor := func(t *testing.T) (cs consolePageStation, keyID, token string) {
		t.Helper()
		cs = newConsolePageStation(t)
		cs.save(t, "true")
		keyID, token = cs.signInFrom(t, testPageOrigin, 0x41)
		if err := cs.dal.PutSetting(settingConsolePageKeys, `["ck-12`); err != nil {
			t.Fatal(err)
		}
		cs.hostCLI(t, "off")
		wantKeyStatus(t, cs.dal, keyID, channelKeyStatusActive)
		return cs, keyID, token
	}

	browserReset := func(t *testing.T, cs consolePageStation) {
		t.Helper()
		var out strings.Builder
		env := envOf(map[string]string{envConfigPath: cs.dbPath + ".absent.toml", envDatabaseURL: "sqlite:///" + cs.dbPath})
		if rc := cmdChannelBrowserReset(nil, env, &out); rc != 0 {
			t.Fatalf("channel-browser-reset: rc %d %s", rc, out.String())
		}
	}

	t.Run("a key missing from a damaged list keeps its sign-in until channel-browser-reset", func(t *testing.T) {
		cs, _, token := survivor(t)
		cs.wantSignIn(t, "before the reset", nil, token, true)
		browserReset(t, cs)
		cs.wantSignIn(t, "after the reset", nil, token, false)
		cs.wantSignIn(t, "the Owner's sign-in", nil, cs.owner, true)
	})

	t.Run("a sign-in through such a key ends with channel-browser-reset too", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "true")
		cs.joinFrom(t, testPageOrigin, 0x41)
		if err := cs.dal.PutSetting(settingConsolePageKeys, `["ck-12`); err != nil {
			t.Fatal(err)
		}
		token := signIn(t, cs.channelClientFor(t, 0x41), "")
		box := cs.boxClient(t)
		cs.wantSignIn(t, "before the reset", box, token, true)
		browserReset(t, cs)
		cs.wantSignIn(t, "after the reset", box, token, false)
	})

	t.Run("when its key is missing or cannot be read it is refused on a direct connection, and other sign-ins are not", func(t *testing.T) {
		for name, change := range map[string]string{
			"missing":    `DELETE FROM channel_client_key WHERE id = ?`,
			"unreadable": `ALTER TABLE channel_client_key RENAME TO channel_client_key_away -- ?`,
		} {
			cs, id, token := survivor(t)
			cs.wantSignIn(t, name+", before", nil, token, true)
			var args []any
			if strings.Contains(change, "= ?") {
				args = append(args, id)
			}
			if _, err := cs.dal.wdb.Exec(change, args...); err != nil {
				t.Fatal(err)
			}
			cs.wantSignIn(t, name, nil, token, false)
			cs.wantSignIn(t, name+", the Owner's", nil, cs.owner, true)
		}
	})

	for name, turnOn := range map[string]func(t *testing.T, cs consolePageStation, token string) string{
		"turning enforce mode on": func(t *testing.T, cs consolePageStation, token string) string {
			return cs.turnOnThroughChannel(t, token)
		},
		"the first browser of a new station turning it on by itself": func(t *testing.T, cs consolePageStation, token string) string {
			if err := cs.dal.PutSetting(settingChannelAutoEnforce, "true"); err != nil {
				t.Fatal(err)
			}
			_, _, res, _ := joinThenPresent(t, cs.joinedStation, token, 0x51)
			return res.Token
		},
	} {
		t.Run("the fresh sign-in from "+name+" is tied to the same key", func(t *testing.T) {
			cs, id, token := survivor(t)
			fresh := turnOn(t, cs, token)
			cs.wantSignIn(t, "the fresh sign-in", cs.browser, fresh, true)
			if _, err := cs.dal.wdb.Exec(`UPDATE channel_client_key SET status = 'revoked' WHERE id = ?`, id); err != nil {
				t.Fatal(err)
			}
			cs.wantSignIn(t, "after the key was revoked", cs.browser, fresh, false)
		})
	}
}

func TestPasswordJoinFromAConsolePageThatIsOff(t *testing.T) {
	t.Run("the start is refused", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "false")
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", testBrowserKeySPKI(t, 0x41), relay{origin: testPageOrigin})
		want := `{"error":{"code":"forbidden","message":"a browser cannot join from the console page while that page is turned off"}}`
		if r.stage != "start" || r.status != http.StatusForbidden || strings.TrimSpace(r.body) != want {
			t.Errorf("want start 403 %s, got %s %d %s", want, r.stage, r.status, r.body)
		}
	})

	t.Run("the finish alone is refused, and no key is stored", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "false")
		spki := testBrowserKeySPKI(t, 0x41)
		r := browserJoin(t, cs.srv.URL, enforceTestPassword, "", spki, relay{finishOrigin: testPageOrigin})
		want := `{"error":{"code":"conflict","message":"the join did not complete: the console page was turned off meanwhile"}}`
		if r.stage != "finish" || r.status != http.StatusConflict || strings.TrimSpace(r.body) != want {
			t.Errorf("want finish 409 %s, got %s %d %s", want, r.stage, r.status, r.body)
		}
		if k, err := cs.dal.GetChannelClientKeyByPublicKey(spki); err != nil || k != nil {
			t.Errorf("stored key: want none, got %+v %v", k, err)
		}
	})

	t.Run("the station's own address and any other one still join", func(t *testing.T) {
		cs := newConsolePageStation(t)
		cs.save(t, "false")
		cs.joinFrom(t, "https://proxied-station.example", 0x42)
		builtWithPage(t, cs.srv.URL+"/")
		cs.joinFrom(t, cs.srv.URL, 0x43)
	})
}
