package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"shared"
	"shared/signedfilestest"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

const signedListPath = "/api/binaries/signature"

// asRelease makes this process an ocwarden that a release built.
func asRelease(t *testing.T) {
	t.Helper()
	prev := signedRelease
	signedRelease = "1"
	t.Cleanup(func() { signedRelease = prev })
}

// trustOnly replaces the keys this process was built with.
func trustOnly(t *testing.T, signer signedfilestest.Signer) {
	t.Helper()
	prev := shared.ReleaseKeys
	shared.ReleaseKeys = signedfilestest.Keys(signer)
	t.Cleanup(func() { shared.ReleaseKeys = prev })
}

// platformList names both programs of this test's platform.
func platformList(agent, warden string) map[string]string {
	platform := runtime.GOOS + "-" + runtime.GOARCH
	return map[string]string{
		platform + "/ocagent":  shared.SHA256Hex([]byte(agent)),
		platform + "/ocwarden": shared.SHA256Hex([]byte(warden)),
	}
}

// signedStation is a station as the self-update loop sees it. Each request is
// recorded with the time since the start.
type signedStation struct {
	mu         sync.Mutex
	start      time.Time
	sha        string
	list       []byte // nil: 404
	listStatus int    // not 0: this instead of list
	listErr    error
	agent      string
	warden     string
	postStatus int
	gets       []string
	posts      []string
}

func (s *signedStation) set(change func(*signedStation)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change(s)
}

func (s *signedStation) get(path string) (int, []byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	name := map[string]string{versionPath: "version", signedListPath: "list", agentBinaryPath: "ocagent", wardenBinaryPath: "ocwarden"}[path]
	s.gets = append(s.gets, time.Since(s.start).String()+" "+name)
	switch name {
	case "version":
		return 200, []byte(`{"git_sha":"` + s.sha + `"}`), nil
	case "list":
		switch {
		case s.listErr != nil:
			return 0, nil, s.listErr
		case s.listStatus != 0:
			return s.listStatus, []byte("no"), nil
		case s.list == nil:
			return 404, []byte(`{"error":"not found"}`), nil
		}
		return 200, s.list, nil
	case "ocagent":
		return 200, []byte(s.agent), nil
	case "ocwarden":
		return 200, []byte(s.warden), nil
	}
	return 0, nil, fmt.Errorf("nothing is served at %s", path)
}

func (s *signedStation) post(path string, payload map[string]any) (int, map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	body, _ := json.Marshal(payload)
	s.posts = append(s.posts, time.Since(s.start).String()+" "+path+" "+string(body))
	return s.postStatus, nil
}

// asked is when each of what was requested.
func (s *signedStation) asked(what string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	times := []string{}
	for _, g := range s.gets {
		if at, name, _ := strings.Cut(g, " "); name == what {
			times = append(times, at)
		}
	}
	return times
}

func (s *signedStation) reports() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string{}, s.posts...)
}

// signedLoop is a release's warden running its real self-update loop in a
// synctest bubble, with warden-v1 and agent-v1 on disk.
type signedLoop struct {
	*updater
	station *signedStation
	signer  signedfilestest.Signer
	dir     string
	log     *logLines
	execs   int
	ended   chan struct{}
}

func startSignedLoop(t *testing.T, prepare func(*signedLoop)) *signedLoop {
	t.Helper()
	dir := t.TempDir()
	stageBinary(t, filepath.Join(dir, "ocwarden"), "warden-v1")
	stageBinary(t, filepath.Join(dir, "ocagent"), "agent-v1")
	signer := signedfilestest.NewSigner(t)
	l := &signedLoop{station: &signedStation{start: time.Now(), sha: "sha-2", agent: "agent-v2", warden: "warden-v2", postStatus: 200},
		signer: signer, dir: dir, log: &logLines{}, ended: make(chan struct{})}
	l.station.list = signer.Members(t, platformList("agent-v2", "warden-v2"))
	l.updater = &updater{
		get: l.station.get, download: l.station.get, post: l.station.post,
		ops:      swapOps{inner: osUpdaterOps{}},
		selfPath: filepath.Join(dir, "ocwarden"), agentPath: filepath.Join(dir, "ocagent"),
		interval: selfUpdateInterval, backoffStart: selfUpdateBackoffStart, backoffCap: selfUpdateBackoffCap,
		sleep: sleepUntil, kick: make(chan struct{}, 1), now: time.Now, logf: l.log.logf, agentID: "warden-1",
		execSelf: func() error { l.execs++; return errors.New("not in a test") }, exit: func(int) {},
		signedOnly: true, signatureKeys: signedfilestest.Keys(signer),
	}
	if prepare != nil {
		prepare(l)
	}
	ctx, stop := context.WithCancel(context.Background())
	go func() { defer close(l.ended); l.run(ctx) }()
	t.Cleanup(func() { stop(); <-l.ended })
	return l
}

// until waits for the time since the start, and for what happens at that time.
func (l *signedLoop) until(d time.Duration) {
	time.Sleep(d - time.Since(l.station.start))
	synctest.Wait()
}

func (l *signedLoop) wantAsked(t *testing.T, what string, want ...string) {
	t.Helper()
	if got := l.station.asked(what); !slices.Equal(got, want) {
		t.Errorf("%s was requested at %v, want %v", what, got, want)
	}
}

func (l *signedLoop) wantDisk(t *testing.T, want ...string) {
	t.Helper()
	if got := dirState(t, l.dir); !slices.Equal(got, want) {
		t.Errorf("on disk: %v, want %v", got, want)
	}
}

func (l *signedLoop) wantUntouched(t *testing.T) {
	t.Helper()
	l.wantDisk(t, "ocagent=agent-v1", "ocwarden=warden-v1")
	select {
	case <-l.ended:
		t.Error("the self-update loop ended")
	default:
	}
}

func (l *signedLoop) wantReports(t *testing.T, want ...string) {
	t.Helper()
	if got := l.station.reports(); !slices.Equal(got, want) {
		t.Errorf("reported\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// A bubble starts at midnight UTC on 2000-01-01.
func refusedReport(at, stamp, reason, program string) string {
	if program != "" {
		program = `,"program":"` + program + `"`
	}
	return at + ` /api/monitoring/telemetry {"self_update":{"refused":{"at":"2000-01-01T` + stamp + `Z"` + program + `,"reason":"` + reason + `"}}}`
}

func TestSelfUpdateOfARelease(t *testing.T) {
	inBubble := func(name string, test func(t *testing.T)) {
		t.Run(name, func(t *testing.T) { synctest.Test(t, test) })
	}

	inBubble("programs that are already the signed ones are not downloaded, and the version is then done", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.station.list = l.signer.Members(t, platformList("agent-v1", "warden-v1"))
		})
		l.until(31 * time.Minute)
		l.wantAsked(t, "version", "15m0s", "30m0s")
		l.wantAsked(t, "list", "15m0s")
		l.wantAsked(t, "ocagent")
		l.wantAsked(t, "ocwarden")
		l.wantUntouched(t)
		l.wantReports(t)
	})

	inBubble("signed programs replace both, ocagent first, and the warden execs", func(t *testing.T) {
		l := startSignedLoop(t, nil)
		l.until(16 * time.Minute)
		if want := []string{"15m0s version", "15m0s list", "15m0s ocagent", "15m0s ocwarden"}; !slices.Equal(l.station.gets, want) {
			t.Errorf("requested %v, want %v", l.station.gets, want)
		}
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden.prev=warden-v1", "ocwarden=warden-v2")
		if want := []string{
			"[ocwarden] self-update: replaced ocagent at " + l.agentPath + " (backup: " + l.agentPath + ".prev)",
			"[ocwarden] self-update: replaced ocwarden at " + l.selfPath + " (backup: " + l.selfPath + ".prev)",
		}; len(l.log.lines) < 2 || !slices.Equal(l.log.lines[:2], want) {
			t.Errorf("log = %q, want it to start with %q", l.log.lines, want)
		}
		if l.execs != 1 {
			t.Errorf("exec'd %d times, want 1", l.execs)
		}
	})

	inBubble("only the program that differs is downloaded", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.station.list = l.signer.Members(t, platformList("agent-v2", "warden-v1"))
		})
		l.until(31 * time.Minute)
		l.wantAsked(t, "ocagent", "15m0s")
		l.wantAsked(t, "ocwarden")
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden=warden-v1")
		l.wantAsked(t, "list", "15m0s")
	})

	inBubble("a program that will not run is not swapped in, and is not a refusal", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.ops = swapOps{inner: osUpdaterOps{}, failOn: "probe"}
		})
		l.until(17 * time.Minute)
		l.wantAsked(t, "ocagent", "15m0s", "16m0s")
		l.wantUntouched(t)
		l.wantReports(t)
	})

	inBubble("a list signed with the spare key is accepted", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.signatureKeys = signedfilestest.Keys(signedfilestest.NewSigner(t), l.signer)
		})
		l.until(16 * time.Minute)
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden.prev=warden-v1", "ocwarden=warden-v2")
	})

	inBubble("a station put back to an older signed release is followed", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.station.list = l.signer.Members(t, platformList("agent-v1", "warden-v1"))
		})
		l.until(16 * time.Minute)
		l.station.set(func(s *signedStation) {
			s.sha, s.agent, s.warden = "sha-1", "agent-v0", "warden-v0"
			s.list = l.signer.Members(t, platformList("agent-v0", "warden-v0"))
		})
		l.until(31 * time.Minute)
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v0", "ocwarden.prev=warden-v1", "ocwarden=warden-v0")
	})

	for _, c := range []struct {
		name    string
		list    func(t *testing.T, s signedfilestest.Signer) []byte
		reason  string
		program string
	}{
		{"a station without a list, or too old to have the route,", func(*testing.T, signedfilestest.Signer) []byte { return nil }, "no_signature", ""},
		{"an empty list", func(*testing.T, signedfilestest.Signer) []byte { return []byte{} }, "bad_signature", ""},
		{"a list signed with an unknown key", func(t *testing.T, _ signedfilestest.Signer) []byte {
			return signedfilestest.NewSigner(t).Members(t, platformList("agent-v2", "warden-v2"))
		}, "bad_signature", ""},
		{"a signed list of another kind", func(t *testing.T, s signedfilestest.Signer) []byte {
			return s.Release(t, "v2", platformList("agent-v2", "warden-v2"))
		}, "bad_signature", ""},
		{"a signed list without this platform's ocwarden", func(t *testing.T, s signedfilestest.Signer) []byte {
			files := platformList("agent-v2", "warden-v2")
			delete(files, runtime.GOOS+"-"+runtime.GOARCH+"/ocwarden")
			files["plan9-mips/ocwarden"] = shared.SHA256Hex([]byte("warden-v2"))
			return s.Members(t, files)
		}, "bad_signature", "ocwarden"},
	} {
		inBubble(c.name+" is refused at once: nothing is downloaded, one report, and the checks go on", func(t *testing.T) {
			l := startSignedLoop(t, func(l *signedLoop) { l.station.list = c.list(t, l.signer) })
			l.until(24*time.Hour + time.Second)
			if n := len(l.station.asked("list")); n != 96 {
				t.Errorf("the list was requested %d times in 24 hours, want 96", n)
			}
			l.wantAsked(t, "ocagent")
			l.wantAsked(t, "ocwarden")
			l.wantUntouched(t)
			l.wantReports(t, refusedReport("15m0s", "00:15:00", c.reason, c.program))
		})
	}

	for _, c := range []struct {
		name    string
		spoil   func(*signedStation)
		program string
		agentAt []string
		wardAt  []string
	}{
		{"ocagent", func(s *signedStation) { s.agent = "agent-false" }, "ocagent", []string{"15m0s", "16m0s", "6h16m0s", "12h16m0s"}, nil},
		{"ocwarden", func(s *signedStation) { s.warden = "warden-false" }, "ocwarden",
			[]string{"15m0s", "16m0s", "6h16m0s", "12h16m0s"}, []string{"15m0s", "16m0s", "6h16m0s", "12h16m0s"}},
		{"ocagent of no bytes", func(s *signedStation) { s.agent = "" }, "ocagent", []string{"15m0s", "16m0s", "6h16m0s", "12h16m0s"}, nil},
	} {
		inBubble("a false "+c.name+" is downloaded once more after a minute, then refused and downloaded every 6 hours, with one report", func(t *testing.T) {
			l := startSignedLoop(t, func(l *signedLoop) { c.spoil(l.station) })
			l.until(15*time.Minute + time.Second)
			l.wantReports(t)
			l.until(13 * time.Hour)
			l.wantAsked(t, "ocagent", c.agentAt...)
			l.wantAsked(t, "ocwarden", c.wardAt...)
			l.wantUntouched(t)
			l.wantReports(t, refusedReport("16m0s", "00:16:00", "bad_signature", c.program))
			if n := len(l.station.asked("list")); n < 13*4 {
				t.Errorf("the list was requested %d times in 13 hours, want it every 15 minutes", n)
			}
		})
	}

	inBubble("another false file is reported again", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
		l.until(time.Hour)
		l.station.set(func(s *signedStation) { s.agent = "agent-false-2" })
		l.until(7 * time.Hour)
		l.wantReports(t, refusedReport("16m0s", "00:16:00", "bad_signature", "ocagent"),
			refusedReport("6h16m0s", "06:16:00", "bad_signature", "ocagent"))
	})

	inBubble("a station that was only being replaced gets its programs taken a minute later, without a report", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
		l.until(15*time.Minute + 30*time.Second)
		l.station.set(func(s *signedStation) { s.agent = "agent-v2" })
		l.until(17 * time.Minute)
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden.prev=warden-v1", "ocwarden=warden-v2")
		for _, r := range l.station.reports() {
			if strings.Contains(r, "refused") {
				t.Errorf("reported a refusal: %s", r)
			}
		}
	})

	inBubble("reconnects read the version and the list but download nothing, before the second try and after the refusal", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
		l.until(15*time.Minute + 10*time.Second)
		l.Kick()
		l.until(15*time.Minute + 20*time.Second)
		l.Kick()
		l.until(16*time.Minute + 10*time.Second)
		for i := range 20 {
			l.Kick()
			l.until(16*time.Minute + time.Duration(20+i)*time.Second)
		}
		l.wantAsked(t, "ocagent", "15m0s", "16m0s")
		if n := len(l.station.asked("list")); n != 24 {
			t.Errorf("the list was requested %d times, want 24: two checks and 22 reconnects", n)
		}
		l.wantUntouched(t)
	})

	inBubble("the update command downloads refused programs at once, and does not report the same refusal again", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
		l.until(time.Hour + time.Minute)
		l.UpdateNow()
		l.until(8 * time.Hour)
		l.wantAsked(t, "ocagent", "15m0s", "16m0s", "1h1m0s", "7h1m0s")
		l.wantUntouched(t)
		l.wantReports(t, refusedReport("16m0s", "00:16:00", "bad_signature", "ocagent"))
	})

	inBubble("an update command the station could not answer still counts once it can", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
		l.until(time.Hour + time.Minute)
		l.station.set(func(s *signedStation) { s.listErr = errors.New("connection reset") })
		l.UpdateNow()
		l.until(time.Hour + time.Minute + 30*time.Second)
		l.station.set(func(s *signedStation) { s.listErr = nil })
		l.until(2 * time.Hour)
		l.wantAsked(t, "ocagent", "15m0s", "16m0s", "1h2m0s")
	})

	for _, c := range []struct {
		name   string
		change func(t *testing.T, l *signedLoop, s *signedStation)
	}{
		{"version", func(_ *testing.T, _ *signedLoop, s *signedStation) { s.sha = "sha-3" }},
		{"list", func(t *testing.T, l *signedLoop, s *signedStation) {
			s.list = l.signer.Members(t, platformList("agent-v2", "warden-v2")) // another signature, so other bytes
		}},
	} {
		inBubble("after a refusal, another "+c.name+" is checked in full at the next poll", func(t *testing.T) {
			l := startSignedLoop(t, func(l *signedLoop) { l.station.agent = "agent-false" })
			l.until(20 * time.Minute)
			l.station.set(func(s *signedStation) { c.change(t, l, s); s.agent = "agent-v2" })
			l.until(32 * time.Minute)
			l.wantAsked(t, "ocagent", "15m0s", "16m0s", "31m0s")
			l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden.prev=warden-v1", "ocwarden=warden-v2")
		})
	}

	inBubble("a station that goes back to the version this machine has and then offers the refused one again is checked in full", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.lastSHA = "sha-1"
			l.station.agent = "agent-false"
		})
		l.until(20 * time.Minute)
		l.station.set(func(s *signedStation) { s.sha = "sha-1" })
		l.until(32 * time.Minute)
		l.station.set(func(s *signedStation) { s.sha, s.agent = "sha-2", "agent-v2" })
		l.until(47 * time.Minute)
		l.wantAsked(t, "ocagent", "15m0s", "16m0s", "46m0s")
	})

	inBubble("a station that goes back after only ocagent was replaced takes ocagent back too", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) {
			l.lastSHA = "sha-1"
			l.ops = swapOps{inner: osUpdaterOps{}, failOn: "probe-ocwarden"}
		})
		l.until(15 * time.Minute)
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden=warden-v1")
		l.station.set(func(s *signedStation) {
			s.sha, s.agent, s.warden = "sha-1", "agent-v1", "warden-v1"
			s.list = l.signer.Members(t, platformList("agent-v1", "warden-v1"))
		})
		l.until(17 * time.Minute)
		l.wantDisk(t, "ocagent.prev=agent-v2", "ocagent=agent-v1", "ocwarden=warden-v1")
	})

	inBubble("a missing list is reported once for each version of the station", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.list = nil })
		l.until(time.Hour + time.Minute)
		l.station.set(func(s *signedStation) { s.sha = "sha-3" })
		l.until(3 * time.Hour)
		l.wantReports(t, refusedReport("15m0s", "00:15:00", "no_signature", ""), refusedReport("1h15m0s", "01:15:00", "no_signature", ""))
	})

	for _, c := range []struct {
		name string
		fail func(*signedStation)
	}{
		{"answers 503 for the list", func(s *signedStation) { s.listStatus = 503 }},
		{"answers 403 for the list", func(s *signedStation) { s.listStatus = 403 }},
		{"drops the connection", func(s *signedStation) { s.listErr = errors.New("connection reset") }},
	} {
		inBubble("a station that "+c.name+" is asked again with the usual backoff, and it is not a refusal", func(t *testing.T) {
			l := startSignedLoop(t, func(l *signedLoop) { c.fail(l.station) })
			l.until(31 * time.Minute)
			l.wantAsked(t, "list", "15m0s", "16m0s", "18m0s", "22m0s", "30m0s")
			l.wantAsked(t, "ocagent")
			l.wantUntouched(t)
			l.wantReports(t)
		})
	}

	inBubble("a refusal the station does not take is reported again on later polls until it does, with the time of the refusal", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.station.list, l.station.postStatus = nil, 0 })
		l.until(16 * time.Minute)
		l.station.set(func(s *signedStation) { s.postStatus = 422 })
		l.until(31 * time.Minute)
		l.station.set(func(s *signedStation) { s.postStatus = 503 })
		l.until(46 * time.Minute)
		l.station.set(func(s *signedStation) { s.postStatus = 200 })
		l.until(5 * time.Hour)
		l.wantReports(t,
			refusedReport("15m0s", "00:15:00", "no_signature", ""), refusedReport("30m0s", "00:15:00", "no_signature", ""),
			refusedReport("45m0s", "00:15:00", "no_signature", ""), refusedReport("1h0m0s", "00:15:00", "no_signature", ""))
		l.wantUntouched(t)
	})

	inBubble("credentials are still renewed while programs are refused", func(t *testing.T) {
		renewals := 0
		l := startSignedLoop(t, func(l *signedLoop) {
			l.station.list = nil
			l.tokfilePath = filepath.Join(l.dir, "tok")
			l.writeTok = func(string, string) error { return nil }
			l.renew = func() (int, map[string]any, error) { renewals++; return 503, nil, nil }
		})
		l.until(16 * time.Minute)
		l.RenewNow()
		l.until(17 * time.Minute)
		if renewals != 1 {
			t.Errorf("asked for a new credential %d times, want 1", renewals)
		}
		l.wantUntouched(t)
	})

	inBubble("a warden somebody built takes a release's programs without asking for a list", func(t *testing.T) {
		l := startSignedLoop(t, func(l *signedLoop) { l.signedOnly = false })
		l.until(16 * time.Minute)
		l.wantAsked(t, "list")
		l.wantDisk(t, "ocagent.prev=agent-v1", "ocagent=agent-v2", "ocwarden.prev=warden-v1", "ocwarden=warden-v2")
	})
}

func TestBuildSelfUpdaterTakesTheRulesOfItsOwnBuild(t *testing.T) {
	build := func() *updater {
		return buildSelfUpdater(Config{Base: "https://station.example", Token: jwtWardenOne, ID: "warden-1"},
			rawEnv{lookup: homeEnv(t.TempDir())}, func(string, ...any) {}, os.Executable,
			func(string, []string, []string) error { return errors.New("not in a test") })
	}
	if build().signedOnly {
		t.Error("an ocwarden somebody built accepts only signed programs")
	}
	asRelease(t)
	u := build()
	if !u.signedOnly {
		t.Error("a release's ocwarden accepts unsigned programs")
	}
	if len(u.signatureKeys) == 0 || !reflect.DeepEqual(u.signatureKeys, shared.ReleaseKeys) {
		t.Error("a release's ocwarden does not check with the release keys")
	}
}

func TestAReleasesWardenServesAStationThatHasNoSignatureRoute(t *testing.T) {
	asRelease(t)
	reported := make(chan string, 1)
	station := newFakeStation(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/events":
			holdEventStream(w, r)
		case "/api/version":
			_, _ = io.WriteString(w, `{"git_sha":"sha-old"}`)
		case signedListPath:
			w.WriteHeader(http.StatusNotFound)
		case "/api/agent/binary", "/api/warden/binary":
			t.Errorf("%s was downloaded without a signed list", r.URL.Path)
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/api/monitoring/telemetry":
			body, _ := io.ReadAll(r.Body)
			if bytes.Contains(body, []byte("self_update")) {
				select {
				case reported <- r.Header.Get("Authorization") + " " + string(body):
				default:
				}
			}
			_, _ = io.WriteString(w, "{}")
		default:
			_, _ = io.WriteString(w, "{}")
		}
	}))
	useFreshTransports(t)
	home := plainTempDir(t)
	writeOwnerOnly(t, filepath.Join(home, ".officraft-serve-test", "warden", "exec-warden.tok"), testWardenToken)
	warden := startServing(t, station.srv.URL, home, nil, func(string) (string, error) { return "", errors.New("not staged in this test") })
	select {
	case got := <-reported:
		if want := "Bearer " + testWardenToken + ` {"self_update":{"refused":{"at":"`; !strings.HasPrefix(got, want) || !strings.HasSuffix(got, `","reason":"no_signature"}}}`) {
			t.Errorf("reported %q, want a no_signature refusal", got)
		}
	case <-time.After(20 * time.Second):
		t.Fatalf("no refusal was reported; output:\n%s", warden.out.String())
	}
	select {
	case <-warden.done:
		t.Error("the warden ended after a refusal")
	default:
	}
}

func TestInstallOfARelease(t *testing.T) {
	signer := signedfilestest.NewSigner(t)
	goodList := signer.Members(t, platformList("OCAGENT-BYTES", "OCWARDEN-BYTES"))
	const refusedTail = " — no program on this machine was replaced. " +
		"Use that station's own install command instead (its console, Monitor › Machines); it downloads the station's own ocwarden first"
	refusedText := func(base, why string) string {
		return "[ocwarden install] FATAL: refusing: this ocwarden is an OffiCraft release and installs only programs OffiCraft signed, and " +
			base + " did not pass: " + why + refusedTail
	}
	cases := []struct {
		name       string
		list       []byte
		listStatus int
		ocagent    string
		wantFatal  func(base string) string // nil: installed
		downloads  bool
	}{
		{name: "the signed ocagent is installed", list: goodList, listStatus: 200, ocagent: "OCAGENT-BYTES", downloads: true},
		{name: "a station without a list is refused", listStatus: 404, ocagent: "OCAGENT-BYTES",
			wantFatal: func(b string) string { return refusedText(b, "the station provides no signature for its programs") }},
		{name: "a list signed with an unknown key is refused", listStatus: 200, ocagent: "OCAGENT-BYTES",
			list:      signedfilestest.NewSigner(t).Members(t, platformList("OCAGENT-BYTES", "OCWARDEN-BYTES")),
			wantFatal: func(b string) string { return refusedText(b, "no known key made this signature") }},
		{name: "a list without this platform is refused", listStatus: 200, ocagent: "OCAGENT-BYTES",
			list: signer.Members(t, map[string]string{"plan9-mips/ocagent": shared.SHA256Hex([]byte("OCAGENT-BYTES"))}),
			wantFatal: func(b string) string {
				return refusedText(b, "the signed list does not name "+runtime.GOOS+"-"+runtime.GOARCH+"/ocagent")
			}},
		{name: "an ocagent that is not the signed one is refused", list: goodList, listStatus: 200, ocagent: "FALSE-BYTES", downloads: true,
			wantFatal: func(b string) string {
				return refusedText(b, "the ocagent the station serves is not the one in the signed list")
			}},
		{name: "a station that cannot answer stops the install", listStatus: 503, ocagent: "OCAGENT-BYTES",
			wantFatal: func(b string) string {
				return "[ocwarden install] FATAL: check the signature of ocagent from " + b + ": GET /api/binaries/signature: status 503"
			}},
	}
	for _, viaJoin := range []bool{false, true} {
		for _, c := range cases {
			path := "with OC_TOKEN"
			if viaJoin {
				path = "with a join code"
			}
			t.Run(path+", "+c.name, func(t *testing.T) {
				asRelease(t)
				var mu sync.Mutex
				var seen []string
				handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					via := "direct"
					if r.TLS != nil && len(r.TLS.PeerCertificates) == 1 {
						via = "channel"
					}
					mu.Lock()
					seen = append(seen, r.URL.Path+" via "+via)
					mu.Unlock()
					if r.URL.Path == signedListPath {
						w.WriteHeader(c.listStatus)
						_, _ = w.Write(c.list)
						return
					}
					_, _ = io.WriteString(w, c.ocagent)
				})
				home := t.TempDir()
				var base, via string
				argv := []string{"install", "--force", "--canonical"}
				env := map[string]string{"HOME": home}
				if viaJoin {
					station := newFakeStation(t, handler)
					newFakeJoinStationWithKey(t, `{"token":"tok-new","machine_id":"m-new"}`, station.key)
					base, via = station.srv.URL, "channel"
					argv = append(argv, "--base", base, "--server-key", hex.EncodeToString(digestOf(station.spki)), "--join-code", "code-123")
				} else {
					station := httptest.NewServer(handler)
					t.Cleanup(station.Close)
					base, via = station.URL, "direct"
					env["OC_BASE"], env["OC_TOKEN"] = base, jwtWardenOne
				}
				sys := joinedInstallHost(t, home)
				trustOnly(t, signer)
				w := home + "/.officraft/warden"
				old := map[string]string{w + "/ocwarden": "OLD-OCWARDEN", w + "/ocagent": "OLD-OCAGENT", w + "/officraft": "OLD-ANCHOR"}
				for p, body := range old {
					sys.files[p] = body
				}
				before := len(sys.files)
				var out strings.Builder
				rc := realMain(argv, envMap(env), &out)

				wantSeen := []string{signedListPath + " via " + via}
				if c.downloads {
					wantSeen = append(wantSeen, "/api/agent/binary via "+via)
				}
				if !slices.Equal(seen, wantSeen) {
					t.Errorf("the station served %v, want %v", seen, wantSeen)
				}
				if c.wantFatal == nil {
					if rc != 0 {
						t.Errorf("rc = %d, want 0; output:\n%s", rc, out.String())
					}
					if sys.files[w+"/ocagent"] != "OCAGENT-BYTES" || sys.files[w+"/ocwarden"] != "OCWARDEN-BYTES" {
						t.Errorf("installed ocagent %q and ocwarden %q", sys.files[w+"/ocagent"], sys.files[w+"/ocwarden"])
					}
					checked, installed := strings.Index(out.String(), "ocagent is the one OffiCraft signed\n"), strings.Index(out.String(), "installed binary (0755)")
					if checked < 0 || installed < checked {
						t.Errorf("ocwarden was replaced before ocagent was checked:\n%s", out.String())
					}
					return
				}
				if rc != 1 {
					t.Errorf("rc = %d, want 1", rc)
				}
				if want := c.wantFatal(base); !strings.Contains(out.String(), want) {
					t.Errorf("output:\n%s\nwant it to contain\n%s", out.String(), want)
				}
				for p, body := range old {
					if sys.files[p] != body {
						t.Errorf("%s holds %q after a refused install, want it untouched", p, sys.files[p])
					}
				}
				if len(sys.files) != before {
					t.Errorf("a refused install left %d files, want the %d from before", len(sys.files), before)
				}
				if runs := sys.runCalls(); viaJoin && runtime.GOOS == "darwin" && len(runs) != 0 {
					t.Errorf("a refused install ran %v", runs)
				}
			})
		}
	}

	t.Run("the operator's own OC_AGENT_BIN is not checked", func(t *testing.T) {
		i, sys, _ := newRecordingInstaller(false)
		i.signedOnly = true
		i.agentGet = func(path string) (int, []byte, error) {
			t.Errorf("requested %s", path)
			return 404, nil, nil
		}
		sys.files["/tmp/clone/ocwarden"], sys.files["/tmp/clone/officraft"], sys.files["/opt/ocagent"] = "OCWARDEN-BYTES", "ANCHOR-BYTES", "LOCAL"
		sys.run = func(string, int) (string, error) { return "\tpid = 4242\n", nil }
		p := installFixture()
		p.ocAgentSrc = "/opt/ocagent"
		if err := i.installSteps(p); err != nil {
			t.Fatal(err)
		}
		if got := sys.files[p.ocAgentBin]; got != "LOCAL" {
			t.Errorf("installed ocagent = %q, want LOCAL", got)
		}
	})

	t.Run("a dry run says it would check, and asks the station nothing", func(t *testing.T) {
		i, _, out := newRecordingInstaller(true)
		i.signedOnly = true
		i.agentGet = func(path string) (int, []byte, error) {
			t.Errorf("requested %s", path)
			return 404, nil, nil
		}
		if err := i.installSteps(installFixture()); err != nil {
			t.Fatal(err)
		}
		if want := "[ocwarden install] DRYRUN would: download ocagent and stop here unless OffiCraft signed it\n"; !strings.HasPrefix(out.String(), want) {
			t.Errorf("log =\n%s\nwant it to start with\n%s", out.String(), want)
		}
	})
}

func TestCheckMembersCmd(t *testing.T) {
	signer := signedfilestest.NewSigner(t)
	files := map[string]string{"darwin-arm64/ocagent": "A1", "darwin-arm64/ocwarden": "W1", "linux-amd64/ocagent": "A2", "linux-amd64/ocwarden": "W2"}
	stage := func(t *testing.T, by signedfilestest.Signer) string {
		dir := t.TempDir()
		sums := map[string]string{}
		for name, body := range files {
			sums[name] = shared.SHA256Hex([]byte(body))
			stageBinary(t, filepath.Join(dir, name), body)
		}
		stageBinary(t, filepath.Join(dir, "members.signed"), string(by.Members(t, sums)))
		return dir
	}
	run := func(args ...string) (int, string, string) {
		var out, errOut bytes.Buffer
		rc := checkMembersCmd(args, signedfilestest.Keys(signer), &out, &errOut)
		return rc, out.String(), errOut.String()
	}
	want := func(t *testing.T, args []string, rc int, out, errOut string) {
		t.Helper()
		if gotRC, gotOut, gotErr := run(args...); gotRC != rc || gotOut != out || gotErr != errOut {
			t.Errorf("= %d, %q, %q\nwant %d, %q, %q", gotRC, gotOut, gotErr, rc, out, errOut)
		}
	}

	t.Run("a folder where every program is the signed one passes", func(t *testing.T) {
		want(t, []string{stage(t, signer)}, 0, "[ocwarden check-members] members.signed is signed and matches all 4 programs\n", "")
	})
	t.Run("a changed and a missing program are both named", func(t *testing.T) {
		dir := stage(t, signer)
		stageBinary(t, filepath.Join(dir, "darwin-arm64/ocwarden"), "W2")
		gone := filepath.Join(dir, "linux-amd64/ocagent")
		if err := os.Remove(gone); err != nil {
			t.Fatal(err)
		}
		want(t, []string{dir}, 1, "", "[ocwarden check-members] FATAL: darwin-arm64/ocwarden is not the one in the signed list\n"+
			"open "+gone+": no such file or directory\n")
	})
	t.Run("a list signed with an unknown key fails", func(t *testing.T) {
		want(t, []string{stage(t, signedfilestest.NewSigner(t))}, 1, "", "[ocwarden check-members] FATAL: members.signed: no known key made this signature\n")
	})
	t.Run("a folder without a list fails", func(t *testing.T) {
		dir := t.TempDir()
		want(t, []string{dir}, 1, "", "[ocwarden check-members] FATAL: open "+dir+"/members.signed: no such file or directory\n")
	})
	t.Run("anything but one folder is a usage error", func(t *testing.T) {
		want(t, nil, 2, "", "usage: ocwarden check-members <folder>\n")
		want(t, []string{"a", "b"}, 2, "", "usage: ocwarden check-members <folder>\n")
	})
	t.Run("the ocwarden verb checks with the release keys and reads no setting", func(t *testing.T) {
		dir := stage(t, signer)
		main := func() (int, string) {
			var out bytes.Buffer
			return realMain([]string{"check-members", dir}, func(k string) string {
				t.Errorf("read %s", k)
				return ""
			}, &out), out.String()
		}
		if rc, out := main(); rc != 1 || out != "" {
			t.Errorf("a list of another signer = %d, %q, want 1 and nothing on stdout", rc, out)
		}
		trustOnly(t, signer)
		if rc, out := main(); rc != 0 || out != "[ocwarden check-members] members.signed is signed and matches all 4 programs\n" {
			t.Errorf("a list of the release signer = %d, %q, want 0 and the summary", rc, out)
		}
	})
}
