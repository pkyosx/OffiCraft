package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestMarkStationShutdown(t *testing.T) {
	t.Run("a stream opened while the marker stands is greeted and then ends itself, while an unmarked station holds the same stream open", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		held := apiEventsStream(t, h, owner, "")
		select {
		case <-held.done:
			t.Fatalf("premise: an unmarked station must hold the stream open, got %q", held.text())
		case <-time.After(400 * time.Millisecond):
		}

		api.markStationShutdown()

		closing := apiEventsStream(t, h, owner, "")
		select {
		case <-closing.done:
		case <-time.After(10 * time.Second):
			t.Fatalf("a stream must end itself while the station is closing, got %q", closing.text())
		}
		if closing.code() != 200 {
			t.Fatalf("want 200, got %d", closing.code())
		}
		if got := closing.text(); got != ": connected\n\n" {
			t.Fatalf("want only the greeting, got %q", got)
		}
		dashboard.wantFrames()
	})

	t.Run("the marker is what the SSE context detach reason reads, and marking again leaves the same one answer", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("premise: a running station reads %q", got)
		}

		api.markStationShutdown()
		api.markStationShutdown()

		if got := api.sseContextDetachReason(); got != "station-shutdown" {
			t.Fatalf("want station-shutdown, got %q", got)
		}
	})
}

func TestBeginSignalShutdown(t *testing.T) {
	t.Run("a session that ends with the station has everything it reported banked, and the station reads as shutting down", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 7)

		api.beginSignalShutdown()

		if got := api.sseContextDetachReason(); got != "station-shutdown" {
			t.Fatalf("want station-shutdown, got %q", got)
		}
		_, h, _, _ = apiTestStackOn(t, d, true)
		want := apiTestMonitoringSession("kip", "Kip", "")
		want["banked_cost"] = 7
		apiWantBody(t, apiTestSession(t, h, owner, "kip"), want)
	})
}

func TestClearStationShutdown(t *testing.T) {
	t.Run("clearing the marker puts the reason back and lets a stream be held open again", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		api.markStationShutdown()

		api.clearStationShutdown()

		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
		stream := apiEventsStream(t, h, owner, "")
		select {
		case <-stream.done:
			t.Fatalf("a cleared station must hold the stream open, got %q", stream.text())
		case <-time.After(400 * time.Millisecond):
		}
		if got := stream.text(); got != ": connected\n\n" {
			t.Fatalf("want only the greeting, got %q", got)
		}
	})

	t.Run("clearing a station that was never marked leaves it exactly where it was", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		api.clearStationShutdown()

		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
	})
}

func TestCancelStationContext(t *testing.T) {
	t.Run("the wired cancel is called, so the station context ends as cancelled", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		api.stationCancel = cancel

		api.cancelStationContext()

		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
			t.Fatalf("the station context must be done")
		}
		if err := ctx.Err(); err != context.Canceled {
			t.Fatalf("want context.Canceled, got %v", err)
		}
	})

	t.Run("a station with no cancel wired is a no-op rather than a panic", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		api.cancelStationContext()

		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
		stream := apiEventsStream(t, h, owner, "")
		select {
		case <-stream.done:
			t.Fatalf("nothing may have been cancelled, got %q", stream.text())
		case <-time.After(400 * time.Millisecond):
		}
		dashboard.wantFrames()
	})
}

func TestDetachReasonForLog(t *testing.T) {
	t.Run("an exit that concluded nothing is still reported as peer-closed", func(t *testing.T) {
		if got := detachReasonForLog(sseDetachReasonUnset); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
	})

	t.Run("every concluded cause is printed exactly as it was recorded", func(t *testing.T) {
		for _, reason := range []string{
			sseDetachReasonTakeover,
			sseDetachReasonPeerClosed,
			sseDetachReasonWriteFailed,
			sseDetachReasonStationShutdown,
			"something nobody records",
		} {
			if got := detachReasonForLog(reason); got != reason {
				t.Fatalf("detachReasonForLog(%q) = %q", reason, got)
			}
		}
	})
}

func TestSseContextDetachReason(t *testing.T) {
	t.Run("a context that ended on a running station reads as the peer closing", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
	})

	t.Run("the same ended context reads as the station closing once the shutdown marker stands, and reverts when it is cleared", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		api.markStationShutdown()

		if got := api.sseContextDetachReason(); got != "station-shutdown" {
			t.Fatalf("want station-shutdown, got %q", got)
		}

		api.clearStationShutdown()

		if got := api.sseContextDetachReason(); got != "peer-closed" {
			t.Fatalf("want peer-closed, got %q", got)
		}
	})
}

// sseUnflushableWriter is a response writer with no Flush method — the one
// shape GET /api/events refuses before it opens a stream.
type sseUnflushableWriter struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (w *sseUnflushableWriter) Header() http.Header         { return w.header }
func (w *sseUnflushableWriter) WriteHeader(status int)      { w.status = status }
func (w *sseUnflushableWriter) Write(p []byte) (int, error) { return w.body.Write(p) }

func TestHandleEventsApiEventsGet(t *testing.T) {
	t.Run("a connection whose response writer cannot stream answers 500", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		w := &sseUnflushableWriter{header: http.Header{}}
		req := httptest.NewRequest("GET", "/api/events", nil)
		req.Header.Set("Authorization", "Bearer "+owner)
		h.ServeHTTP(w, req)

		if w.status != 500 {
			t.Fatalf("want 500, got %d (%s)", w.status, w.body.String())
		}
		var got any
		if err := json.Unmarshal(w.body.Bytes(), &got); err != nil {
			t.Fatalf("non-JSON body: %s", w.body.String())
		}
		apiWantValue(t, "body", got, map[string]any{
			"error": map[string]any{
				"code":    "internal_error",
				"message": "streaming unsupported",
			},
		})
		if ct := w.header.Get("Content-Type"); ct != "application/json" {
			t.Fatalf("want application/json, got %q", ct)
		}
		dashboard.wantFrames()
	})

	t.Run("an owner connection opens the stream with the SSE headers and is fanned every delta published while it is held", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)

		stream := apiEventsStream(t, h, owner, "")

		if stream.code() != 200 {
			t.Fatalf("want 200, got %d (%q)", stream.code(), stream.text())
		}
		for header, want := range map[string]string{
			"Content-Type":      "text/event-stream; charset=utf-8",
			"Cache-Control":     "no-cache",
			"X-Accel-Buffering": "no",
		} {
			if got := stream.header.Get(header); got != want {
				t.Fatalf("%s = %q, want %q", header, got, want)
			}
		}
		// The name is spelled out: installed ocagents read this exact header.
		if got := stream.header.Get("X-Officraft-Station-Sha"); got != api.processSHA {
			t.Fatalf("X-Officraft-Station-Sha = %q, want the running build %q", got, api.processSHA)
		}
		if got := stream.text(); got != ": connected\n\n" {
			t.Fatalf("the stream must open with the connected greeting, got %q", got)
		}

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"acct/x"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		stream.waitFor("\ndata: ")
		stream.wantWireFrames(map[string]any{
			"seq":   1,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "acct/x",
				"epoch":   1,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})

		if row := apiTestSession(t, h, owner, "kip"); row["presence"] != "offline" {
			t.Fatalf("the owner connection must project nobody online, kip presence = %v", row["presence"])
		}
	})

	t.Run("an agent connection projects its member online for the life of the stream and banks the live cost when it drops", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`)
		if status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		stream := apiEventsStream(t, h, agent, "")

		apiWantValue(t, "session-online", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "online",
			"cost":        2.5,
			"banked_cost": nil,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})

		stream.stop()

		apiWantValue(t, "session-offline", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "offline",
			"cost":        nil,
			"banked_cost": 2.5,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})
		kipDelta := func(seq int, trigger string) map[string]any {
			return map[string]any{
				"seq":   seq,
				"topic": "member",
				"op":    "patch",
				"data": map[string]any{
					"entity":  "member",
					"key":     "owner::kip",
					"epoch":   seq,
					"deleted": false,
					"payload": map[string]any{
						"id":            "kip",
						"name":          "Kip",
						"owner_id":      "owner",
						"status":        "active",
						"desired_state": "",
					},
				},
				"ts":      apiAnyNumber,
				"trigger": trigger,
			}
		}
		dashboard.wantFrames(kipDelta(2, "server"), kipDelta(3, "kip"))
	})

	t.Run("every member's connect, drop, reconnect and takeover each tell the owner's cockpit once and the member nothing", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
		reconcileTestPut(t, d, Member{ID: "m-box", Name: "Box", Kind: KindWarden})
		sessionOnline := func(id string) func() bool {
			return func() bool { return apiTestSession(t, h, owner, id)["presence"] == "online" }
		}
		for _, c := range []struct {
			id, name, desired string
			online            func() bool
		}{
			{"kip", "Kip", "", sessionOnline("kip")},
			{"ow-abc123", "Contractor", "", sessionOnline("ow-abc123")},
			{"m-box", "Box", "", func() bool { return apiTestMachineRow(t, h, owner, "m-box")["online"] == true }},
		} {
			dashboard := apiTestListen(t, api, "")
			told := func(step string, online bool) {
				t.Helper()
				dashboard.wantFrames(map[string]any{
					"seq": apiAnyNumber, "topic": "member", "op": "patch",
					"data": map[string]any{
						"entity": "member", "key": "owner::" + c.id, "epoch": apiAnyNumber, "deleted": false,
						"payload": map[string]any{
							"id": c.id, "name": c.name, "owner_id": "owner", "status": "active", "desired_state": c.desired,
						},
					},
					"ts": apiAnyNumber, "trigger": "server",
				})
				if got := c.online(); got != online {
					t.Fatalf("%s after the %s reads online=%v, want %v", c.id, step, got, online)
				}
			}
			agent := apiTestAgentToken(t, api, c.id, "")

			stream := apiEventsStream(t, h, agent, "")
			told("connect", true)
			stream.stop()
			told("drop", false)
			again := apiEventsStream(t, h, agent, "")
			told("reconnect", true)
			time.Sleep(2 * ssePoll)
			again.wantWireFrames()
			successor := apiEventsStream(t, h, agent, "")
			<-again.done
			told("takeover", true)
			successor.stop()
			told("last drop", false)
		}
	})

	for _, c := range []struct {
		name string
		stop func(t *testing.T, h http.Handler, owner, agent string)
	}{
		{"reported stopped", func(t *testing.T, h http.Handler, owner, agent string) {
			if status, data := apiJSON(t, h, "POST", "/api/members/kip/deactivate", owner, ""); status != 200 {
				t.Fatalf("deactivate: want 200, got %d (%v)", status, data)
			}
			if status, data := apiJSON(t, h, "POST", "/api/self/stopped", agent, ""); status != 200 {
				t.Fatalf("report stopped: want 200, got %d (%v)", status, data)
			}
		}},
		{"was force-stopped", func(t *testing.T, h http.Handler, owner, agent string) {
			if status, data := apiJSON(t, h, "POST", "/api/members/kip/force-stop", owner, ""); status != 200 {
				t.Fatalf("force-stop: want 200, got %d (%v)", status, data)
			}
		}},
	} {
		t.Run("the stream of a member that "+c.name+" ending tells the cockpit, which then reads it stopped", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, "kip", "")
			stream := apiEventsStream(t, h, agent, "")
			infraTestReportCost(t, h, agent, 4)
			c.stop(t, h, owner, agent)
			if row := apiTestSession(t, h, owner, "kip"); row["presence"] != "stopping" {
				t.Fatalf("premise: the member is still on its stream, presence = %v", row["presence"])
			}
			dashboard := apiTestListen(t, api, "")

			stream.stop()

			dashboard.wantFrames(map[string]any{
				"seq": apiAnyNumber, "topic": "member", "op": "patch",
				"data": map[string]any{
					"entity": "member", "key": "owner::kip", "epoch": apiAnyNumber, "deleted": false,
					"payload": map[string]any{
						"id": "kip", "name": "Kip", "owner_id": "owner", "status": "active", "desired_state": "offline",
					},
				},
				"ts": apiAnyNumber, "trigger": "server",
			})
			if row := apiTestSession(t, h, owner, "kip"); row["presence"] != "stopped" {
				t.Fatalf("want stopped, got %v", row["presence"])
			}
		})
	}

	t.Run("an edge whose own row write already told the cockpit is not told a second time", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		waking := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/self/waking", waking, ""); status != 200 {
			t.Fatalf("report waking: want 200, got %d (%v)", status, data)
		}
		reconcileTestPut(t, d, Member{ID: "m-doomed", Name: "Doomed", Kind: KindWarden, DesiredState: DesiredStateUninstall})
		doomed := apiEventsStream(t, h, apiTestAgentToken(t, api, "m-doomed", ""), "")
		dashboard := apiTestListen(t, api, "")
		only := func(id, desired, trigger string) {
			t.Helper()
			dashboard.wantFrames(map[string]any{
				"seq": apiAnyNumber, "topic": "member", "op": "patch",
				"data": map[string]any{
					"entity": "member", "key": "owner::" + id, "epoch": apiAnyNumber, "deleted": false,
					"payload": map[string]any{
						"id": id, "name": apiAnyString, "owner_id": "owner", "status": "active", "desired_state": desired,
					},
				},
				"ts": apiAnyNumber, "trigger": trigger,
			})
		}

		apiEventsStream(t, h, waking, "")
		only("kip", "", "kip")
		apiEventsStream(t, h, apiTestAgentToken(t, api, "mira", ServerSelfHost), "")
		only("mira", "offline", "mira")
		doomed.stop()
		only("m-doomed", "offline", "server")
	})

	t.Run("a request without a credential is refused 401 before any stream opens", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/events", "", "")

		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		if row := apiTestSession(t, h, owner, "kip"); row["presence"] != "offline" {
			t.Fatalf("a refused connection must project nobody online, kip presence = %v", row["presence"])
		}
		dashboard.wantFrames()
	})

	for _, kind := range []struct {
		name, id string
		setup    func(t *testing.T, h http.Handler, d *DAL, owner string)
	}{
		{"staff", "kip", func(t *testing.T, h http.Handler, d *DAL, owner string) {}},
		{"outsource", "ow-abc123", func(t *testing.T, h http.Handler, d *DAL, owner string) {
			apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
			apiTestWorkerWantedOnline(t, d, "ow-abc123")
		}},
	} {
		t.Run(kind.name+": a member whose stop is in effect is refused 409 and never re-projects online", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			agent := apiTestAgentToken(t, api, kind.id, "")
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/deactivate", owner, ""); status != 200 {
				t.Fatalf("deactivate: want 200, got %d (%v)", status, data)
			}
			if status, data := apiJSON(t, h, "POST", "/api/self/stopped", agent, ""); status != 200 {
				t.Fatalf("report stopped: want 200, got %d (%v)", status, data)
			}
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "GET", "/api/events", agent, "")

			if status != 409 {
				t.Fatalf("want 409, got %d (%v)", status, data)
			}
			apiWantError(t, data, "conflict",
				"member '"+kind.id+"' has a stop in effect (desired_state=offline) — SSE refused "+
					"(a stopped member must not re-project online; Wake it to reconnect)")
			if row := apiTestSession(t, h, owner, kind.id); row["presence"] != "stopped" {
				t.Fatalf("a refused reconnect must stay stopped, %s presence = %v", kind.id, row["presence"])
			}
			dashboard.wantFrames()
		})

		t.Run(kind.name+": a replacement force-stopped while its predecessor's hand-off is on the row is refused 409 and told nothing", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			if err := d.SetMemberWindDownAnchors(kind.id, 0, 1100, 1000.5, refocusOpContextNotice); err != nil {
				t.Fatalf("SetMemberWindDownAnchors: %v", err)
			}
			agent := apiTestAgentToken(t, api, kind.id, "")
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/force-stop", owner, ""); status != 200 {
				t.Fatalf("force-stop: want 200, got %d (%v)", status, data)
			}
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "GET", "/api/events", agent, "")

			if status != 409 {
				t.Fatalf("want 409, got %d (%v)", status, data)
			}
			apiWantError(t, data, "conflict",
				"member '"+kind.id+"' has a stop in effect (desired_state=offline) — SSE refused "+
					"(a stopped member must not re-project online; Wake it to reconnect)")
			if iat, online := api.hub.LiveCredentialIat(kind.id); online || iat != 0 {
				t.Fatalf("a refused stream must hold nobody online, got (%v, %v)", iat, online)
			}
			dashboard.wantFrames()
		})
	}

	t.Run("a quiet owner stream is sent a named heartbeat event and a quiet agent stream the heartbeat comment, once per heartbeat period", func(t *testing.T) {
		period := 400 * time.Millisecond
		saved := sseHeartbeat
		sseHeartbeat = period
		t.Cleanup(func() { sseHeartbeat = saved })
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		const ownerBeat = "event: heartbeat\ndata: {}\n\n"
		const agentBeat = ": heartbeat\n\n"

		agentStream := apiEventsStream(t, h, agent, "")
		opened := time.Now()
		ownerStream := apiEventsStream(t, h, owner, "")
		beats := func(c *apiEventStream, frame string, n int) time.Time {
			t.Helper()
			deadline := time.Now().Add(10 * time.Second)
			for strings.Count(c.text(), frame) < n {
				if time.Now().After(deadline) {
					t.Fatalf("want %d × %q on the stream, got %q", n, frame, c.text())
				}
				time.Sleep(5 * time.Millisecond)
			}
			return time.Now()
		}
		first := beats(ownerStream, ownerBeat, 1)
		second := beats(ownerStream, ownerBeat, 2)
		beats(agentStream, agentBeat, 2)

		if first.Sub(opened) < period || second.Sub(first) < period {
			t.Fatalf("heartbeats must be a period (%v) apart: first after %v, second after %v more",
				period, first.Sub(opened), second.Sub(first))
		}
		if want := ": connected\n\n" + ownerBeat + ownerBeat; !strings.HasPrefix(ownerStream.text(), want) {
			t.Fatalf("owner stream: want it to start %q, got %q", want, ownerStream.text())
		}
		if got := agentStream.text(); strings.Contains(got, "event: heartbeat") {
			t.Fatalf("an agent stream must not be sent the named heartbeat, got %q", got)
		}
	})

	t.Run("a request body is ignored, so even a malformed one still opens the stream", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		stream := apiEventsStream(t, h, owner, "{{{")

		if stream.code() != 200 {
			t.Fatalf("want 200, got %d (%q)", stream.code(), stream.text())
		}
		if got := stream.text(); got != ": connected\n\n" {
			t.Fatalf("want the connected greeting, got %q", got)
		}
		stream.wantWireFrames()
	})

	t.Run("a second connection for the same member takes the slot over and the first one ends while the member stays online", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		first := apiEventsStream(t, h, agent, "")
		second := apiEventsStream(t, h, agent, "")

		<-first.done
		if first.code() != 200 {
			t.Fatalf("the taken-over stream want 200, got %d (%q)", first.code(), first.text())
		}
		if second.code() != 200 {
			t.Fatalf("the takeover stream want 200, got %d (%q)", second.code(), second.text())
		}
		if row := apiTestSession(t, h, owner, "kip"); row["presence"] != "online" {
			t.Fatalf("the member must stay online across a takeover, kip presence = %v", row["presence"])
		}
	})

	for _, kind := range []struct {
		name, id, display string
		// seq: the frames the setup itself fanned come first.
		seq   int
		setup func(t *testing.T, h http.Handler, d *DAL, owner string)
	}{
		{"staff", "kip", "Kip", 4, func(t *testing.T, h http.Handler, d *DAL, owner string) {
			if status, data := apiJSON(t, h, "POST", "/api/members/kip/activate", owner, `{}`); status != 200 {
				t.Fatalf("activate: %d %v", status, data)
			}
			// The staff first-connect frame rides on spending a waking anchor.
			if err := d.SetMemberWakingSince("kip", 1000); err != nil {
				t.Fatalf("SetMemberWakingSince: %v", err)
			}
		}},
		{"outsource", "ow-abc123", "Contractor", 2, func(t *testing.T, h http.Handler, d *DAL, owner string) {
			apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
			apiTestWorkerWantedOnline(t, d, "ow-abc123")
		}},
	} {
		t.Run(kind.name+": a replacement connecting after its predecessor's collected hand-off is fanned no member frame, the cockpit is, and a stop pressed afterwards reaches it", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			if err := d.SetMemberWindDownAnchors(kind.id, 0, 1100, 1000.5, refocusOpContextNotice); err != nil {
				t.Fatalf("SetMemberWindDownAnchors: %v", err)
			}
			apiTestListen(t, api, ServerSelfHost)
			dashboard := apiTestListen(t, api, "")

			stream, agent, _ := apiTestSessionStream(t, api, kind.id, "")

			trigger := kind.id
			if kind.id == "ow-abc123" {
				trigger = "server"
			}
			dashboard.wantFrames(apiTestMemberFrame(kind.seq, "patch", kind.id,
				apiTestMemberPayload(kind.id, kind.display, "active", "online"), trigger))
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/deactivate", owner, `{}`); status != 200 {
				t.Fatalf("deactivate: %d %v", status, data)
			}
			stream.waitFor("offboard_notice")
			soft := apiTestMemberPayload(kind.id, kind.display, "active", "offline")
			soft["offboard_notice"] = apiTestOffboardNotice
			stream.wantWireFrames(apiTestMemberFrame(kind.seq+1, "patch", kind.id, soft, "owner"))
			// A listener flap while the stop is worked: the predecessor's latch is not this
			// session's report, so the reconnect is admitted rather than retiring it.
			apiEventsStream(t, h, agent, "")
			row := apiTestMemberRow(t, d, kind.id)
			if row.RefocusSince != 0 || row.StoppedSince != 1100 {
				t.Fatalf("the stop must clear the hand-off and leave the latch: refocus_since %v stopped_since %v",
					row.RefocusSince, row.StoppedSince)
			}
			wsWantWardenFrames(t, api, ServerSelfHost)
			if status, data := apiJSON(t, h, "POST", "/api/self/stopped", agent, `{}`); status != 200 {
				t.Fatalf("report stopped: %d %v", status, data)
			}
			wsWantWardenFrames(t, api, ServerSelfHost, wsStopFrame(kind.id))
		})
	}

	t.Run("the session a hand-off was stamped for, reconnecting on its own credential, is still told", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "POST", "/api/members/kip/activate", owner, `{}`); status != 200 {
			t.Fatalf("activate: %d %v", status, data)
		}
		tok, _ := apiTestSessionCredential(t, api, "kip", "")
		stamped := nowSecs()
		if err := d.SetMemberWindDownAnchors("kip", 0, 0, stamped, refocusOpContextNotice); err != nil {
			t.Fatalf("SetMemberWindDownAnchors: %v", err)
		}
		if err := d.SetMemberWakingSince("kip", 1000); err != nil {
			t.Fatalf("SetMemberWakingSince: %v", err)
		}

		stream := apiTestOpenSession(t, api, tok)

		stream.waitFor("offboard_notice")
		soft := apiTestMemberPayload("kip", "Kip", "active", "online")
		soft["offboard_notice"] = apiTestOffboardNotice
		stream.wantWireFrames(apiTestMemberFrame(4, "patch", "kip", soft, "kip"))
	})
}

func TestSseStopGateRefusal(t *testing.T) {
	t.Run("an id the roster does not know and an ordinary active member are both admitted", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		if got := api.sseStopGateRefusal("ghost", 0); got != "" {
			t.Fatalf("an unknown sub must be admitted, got %q", got)
		}
		if got := api.sseStopGateRefusal("kip", 0); got != "" {
			t.Fatalf("an active member must be admitted, got %q", got)
		}
	})

	for _, kind := range []struct {
		name, id string
		setup    func(t *testing.T, h http.Handler, d *DAL, owner string)
	}{
		{"staff", "kip", func(t *testing.T, h http.Handler, d *DAL, owner string) {}},
		{"outsource", "ow-abc123", func(t *testing.T, h http.Handler, d *DAL, owner string) {
			apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
			apiTestWorkerWantedOnline(t, d, "ow-abc123")
		}},
	} {
		stopRefusal := "member '" + kind.id + "' has a stop in effect (desired_state=offline) — " +
			"SSE refused (a stopped member must not re-project online; Wake it to reconnect)"

		t.Run(kind.name+": a member working its close-out is still admitted, and refused the moment it reports stopped", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			agent := apiTestAgentToken(t, api, kind.id, "")
			// A live session keeps the graceful epoch open. Without this connection,
			// deactivation collects the member immediately and the gate is correctly
			// refusing a stopped row rather than exercising the close-out window.
			apiTestListen(t, api, kind.id)
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/deactivate", owner, ""); status != 200 {
				t.Fatalf("deactivate: want 200, got %d (%v)", status, data)
			}

			if got := api.sseStopGateRefusal(kind.id, 0); got != "" {
				t.Fatalf("a close-out in flight must be admitted, got %q", got)
			}

			if status, data := apiJSON(t, h, "POST", "/api/self/stopped", agent, ""); status != 200 {
				t.Fatalf("report stopped: want 200, got %d (%v)", status, data)
			}

			if got := api.sseStopGateRefusal(kind.id, 0); got != stopRefusal {
				t.Fatalf("a finished close-out must be refused, got %q", got)
			}
		})

		t.Run(kind.name+": a member the owner force-stopped is refused without waiting for it to report", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/force-stop", owner, ""); status != 200 {
				t.Fatalf("force-stop: want 200, got %d (%v)", status, data)
			}

			if got := api.sseStopGateRefusal(kind.id, 0); got != stopRefusal {
				t.Fatalf("want the stop refusal, got %q", got)
			}
		})

		t.Run(kind.name+": activating the member again lifts the gate", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kind.setup(t, h, d, owner)
			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/force-stop", owner, ""); status != 200 {
				t.Fatalf("force-stop: want 200, got %d (%v)", status, data)
			}
			if got := api.sseStopGateRefusal(kind.id, 0); got != stopRefusal {
				t.Fatalf("premise: the force-stopped member must be refused, got %q", got)
			}

			if status, data := apiJSON(t, h, "POST", "/api/members/"+kind.id+"/activate", owner, ""); status != 200 {
				t.Fatalf("activate: want 200, got %d (%v)", status, data)
			}

			if got := api.sseStopGateRefusal(kind.id, 0); got != "" {
				t.Fatalf("an activated member must be admitted, got %q", got)
			}
		})
	}

	t.Run("a dismissed member is refused with the roster wording instead", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "DELETE", "/api/members/kip", owner, ""); status != 200 {
			t.Fatalf("dismiss: want 200, got %d (%v)", status, data)
		}

		if got := api.sseStopGateRefusal("kip", 0); got != "member 'kip' is removed from the roster — "+
			"SSE refused (a dismissed member must not re-project online)" {
			t.Fatalf("want the roster refusal, got %q", got)
		}
	})

	t.Run("a released outsource worker is refused with the same roster wording", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusReleased)

		if got := api.sseStopGateRefusal("ow-abc123", 0); got != "member 'ow-abc123' is removed from the roster — "+
			"SSE refused (a dismissed member must not re-project online)" {
			t.Fatalf("want the roster refusal, got %q", got)
		}
	})

	t.Run("a roster read that fails admits even a dismissed member", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "DELETE", "/api/members/kip", owner, ""); status != 200 {
			t.Fatalf("dismiss: want 200, got %d (%v)", status, data)
		}
		if got := api.sseStopGateRefusal("kip", 0); got == "" {
			t.Fatal("premise: a dismissed member must be refused while the roster is readable")
		}

		api.dal = failingDAL(t)

		if got := api.sseStopGateRefusal("kip", 0); got != "" {
			t.Fatalf("a failed roster read must admit, got %q", got)
		}
	})
}

func TestOnFirstConnect(t *testing.T) {
	t.Run("the waking anchor the member reported is spent and the session is anchored in both stores", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/self/waking", agent, ""); status != 200 {
			t.Fatalf("report waking: want 200, got %d (%v)", status, data)
		}
		if m := infraTestMember(t, d, "kip"); m.WakingSince <= 0 {
			t.Fatalf("premise: the waking anchor must stand, got %v", m.WakingSince)
		}
		dashboard := apiTestListen(t, api, "")

		api.onFirstConnect("kip")

		m := infraTestMember(t, d, "kip")
		if m.WakingSince != 0 {
			t.Fatalf("the waking anchor must be spent, got %v", m.WakingSince)
		}
		if m.SessionBootTS <= 0 {
			t.Fatalf("the session must be anchored durably, got %v", m.SessionBootTS)
		}
		if got := api.gauge.Get("kip")["boot_ts"]; got != m.SessionBootTS {
			t.Fatalf("the gauge anchor %v must agree with the durable %v", got, m.SessionBootTS)
		}
		dashboard.wantFrames(map[string]any{
			"seq":   2,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   2,
				"deleted": false,
				"payload": map[string]any{
					"id":            "kip",
					"name":          "Kip",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "kip",
		})
	})

	t.Run("a member with no waking anchor is anchored and nothing else on its row moves", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		before := infraTestMember(t, d, "kip")

		api.onFirstConnect("kip")

		after := infraTestMember(t, d, "kip")
		if after.SessionBootTS <= 0 {
			t.Fatalf("the session must be anchored durably, got %v", after.SessionBootTS)
		}
		before.SessionBootTS = after.SessionBootTS
		if !reflect.DeepEqual(after, before) {
			t.Fatalf("nothing else may move:\n got %+v\nwant %+v", after, before)
		}
	})

	t.Run("a reconnect mid-session leaves the anchor exactly where the first connect put it", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.onFirstConnect("kip")
		anchored := infraTestMember(t, d, "kip").SessionBootTS

		api.onFirstConnect("kip")

		if got := infraTestMember(t, d, "kip").SessionBootTS; got != anchored {
			t.Fatalf("the anchor moved from %v to %v", anchored, got)
		}
		if got := api.gauge.Get("kip")["boot_ts"]; got != anchored {
			t.Fatalf("the gauge anchor moved to %v, want %v", got, anchored)
		}
	})

	t.Run("a worker's session is anchored on the same edge", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)

		api.onFirstConnect("ow-abc123")

		if got := infraTestMember(t, d, "ow-abc123").SessionBootTS; got <= 0 {
			t.Fatalf("the worker's session must be anchored, got %v", got)
		}
	})
}

func TestAnchorSessionBoot(t *testing.T) {
	t.Run("a session nobody has anchored yet is stamped in both stores at once", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)

		api.anchorSessionBoot("kip")

		anchored := infraTestMember(t, d, "kip").SessionBootTS
		if anchored <= 0 {
			t.Fatalf("the durable anchor must be stamped, got %v", anchored)
		}
		if got := api.gauge.Get("kip")["boot_ts"]; got != anchored {
			t.Fatalf("the gauge anchor %v must be the durable one %v", got, anchored)
		}
	})

	t.Run("a station re-exec that emptied the gauge restores the anchor from the roster rather than minting a new one", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.anchorSessionBoot("kip")
		anchored := infraTestMember(t, d, "kip").SessionBootTS
		api.gauge.Delete("kip")

		api.anchorSessionBoot("kip")

		if got := api.gauge.Get("kip")["boot_ts"]; got != anchored {
			t.Fatalf("the restored gauge anchor is %v, want the durable %v", got, anchored)
		}
		if got := infraTestMember(t, d, "kip").SessionBootTS; got != anchored {
			t.Fatalf("the durable anchor moved to %v, want %v", got, anchored)
		}
	})

	t.Run("a gauge anchor with no durable twin is adopted, never overwritten with now", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.gauge.Set("kip", map[string]any{"boot_ts": 1700000000.0, "context_pct": 12.0})

		api.anchorSessionBoot("kip")

		if got := api.gauge.Get("kip")["boot_ts"]; got != 1700000000.0 {
			t.Fatalf("the gauge anchor must be left where it was, got %v", got)
		}
		if got := infraTestMember(t, d, "kip").SessionBootTS; got != 1700000000.0 {
			t.Fatalf("the durable anchor must adopt the gauge's, got %v", got)
		}
		if got := api.gauge.Get("kip")["context_pct"]; got != 12.0 {
			t.Fatalf("the rest of the gauge entry must survive, context_pct = %v", got)
		}
	})

	t.Run("an id the roster does not know is anchored in the gauge alone, and a second call leaves it there", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)

		api.anchorSessionBoot("ghost")

		anchored, ok := api.gauge.Get("ghost")["boot_ts"].(float64)
		if !ok || anchored <= 0 {
			t.Fatalf("the gauge anchor must be stamped, got %v", api.gauge.Get("ghost"))
		}
		row, err := d.GetMember("ghost")
		if err != nil || row != nil {
			t.Fatalf("no roster row may be created, got %v (%v)", row, err)
		}

		api.anchorSessionBoot("ghost")

		if got := api.gauge.Get("ghost")["boot_ts"]; got != anchored {
			t.Fatalf("the anchor moved from %v to %v", anchored, got)
		}
	})

	t.Run("an anchor that is already in agreement is left alone, and nothing is fanned to anybody", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.anchorSessionBoot("kip")
		anchored := infraTestMember(t, d, "kip").SessionBootTS
		dashboard := apiTestListen(t, api, "")

		api.anchorSessionBoot("kip")

		if got := api.gauge.Get("kip")["boot_ts"]; got != anchored {
			t.Fatalf("the gauge anchor moved to %v, want %v", got, anchored)
		}
		dashboard.wantFrames()
	})
}

func TestStampLandedMachine(t *testing.T) {
	t.Run("a connection from the machine the member is pinned to records the landing and fans the roster delta", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		if got := infraTestMember(t, d, "mira").LastMachineID; got != "" {
			t.Fatalf("premise: nothing may be recorded yet, got %q", got)
		}
		dashboard := apiTestListen(t, api, "")

		api.stampLandedMachine("mira", ServerSelfHost)

		if got := infraTestMember(t, d, "mira").LastMachineID; got != ServerSelfHost {
			t.Fatalf("want the landing recorded, got %q", got)
		}
		dashboard.wantFrames(map[string]any{
			"seq":   1,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::mira",
				"epoch":   1,
				"deleted": false,
				"payload": map[string]any{
					"id":            "mira",
					"name":          "Mira",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "offline",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "mira",
		})
	})

	t.Run("a second connection from the same machine costs neither a write nor a delta", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.stampLandedMachine("mira", ServerSelfHost)
		before := infraTestMember(t, d, "mira")
		dashboard := apiTestListen(t, api, "")

		api.stampLandedMachine("mira", ServerSelfHost)

		if !reflect.DeepEqual(infraTestMember(t, d, "mira"), before) {
			t.Fatalf("the row must be untouched:\n got %+v\nwant %+v", infraTestMember(t, d, "mira"), before)
		}
		dashboard.wantFrames()
	})

	t.Run("a claim from anywhere but the pinned machine leaves the known landing alone", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.stampLandedMachine("mira", ServerSelfHost)
		dashboard := apiTestListen(t, api, "")

		api.stampLandedMachine("mira", "m-elsewhere")

		if got := infraTestMember(t, d, "mira").LastMachineID; got != ServerSelfHost {
			t.Fatalf("a wanderer must not rewrite the landing, got %q", got)
		}
		dashboard.wantFrames()
	})

	t.Run("a claimless connection and an id the roster does not know both record nothing", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		api.stampLandedMachine("mira", "")
		api.stampLandedMachine("ghost", ServerSelfHost)

		if got := infraTestMember(t, d, "mira").LastMachineID; got != "" {
			t.Fatalf("a blank claim must record nothing, got %q", got)
		}
		row, err := d.GetMember("ghost")
		if err != nil || row != nil {
			t.Fatalf("no roster row may be created, got %v (%v)", row, err)
		}
		dashboard.wantFrames()
	})

	t.Run("a member with no pin at all is left alone, because nothing can confirm the claim", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		if got := infraTestMember(t, d, "kip").DesiredMachineID; got != "" {
			t.Fatalf("premise: kip must carry no pin, got %q", got)
		}
		dashboard := apiTestListen(t, api, "")

		api.stampLandedMachine("kip", ServerSelfHost)

		if got := infraTestMember(t, d, "kip").LastMachineID; got != "" {
			t.Fatalf("an unverifiable connection must record nothing, got %q", got)
		}
		dashboard.wantFrames()
	})
}

func TestClearSessionBootTS(t *testing.T) {
	t.Run("the session-scoped gauge state and both durable session columns go, while the report itself stays", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent,
			`{"context_pct":45,"compaction_count":3,"auto_compact_window":400000}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		if err := d.SetMemberHandoverNoticedTS("kip", 1700000007); err != nil {
			t.Fatalf("SetMemberHandoverNoticedTS: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		api.clearSessionBootTS("kip")

		infraWantGaugeKeys(t, api, "kip", "rate_limits", "ts")
		m := infraTestMember(t, d, "kip")
		if m.SessionBootTS != 0 {
			t.Fatalf("the durable anchor must be zeroed, got %v", m.SessionBootTS)
		}
		if m.HandoverNoticedTS != 0 {
			t.Fatalf("the notice claim must be zeroed, got %v", m.HandoverNoticedTS)
		}
		dashboard.wantFrames()
	})

	t.Run("clearing again is a clean no-op, and so is clearing an id with no gauge entry and no roster row", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		api.clearSessionBootTS("kip")
		before := infraTestMember(t, d, "kip")

		api.clearSessionBootTS("kip")
		api.clearSessionBootTS("ghost")

		if !reflect.DeepEqual(infraTestMember(t, d, "kip"), before) {
			t.Fatalf("the row must be untouched:\n got %+v\nwant %+v", infraTestMember(t, d, "kip"), before)
		}
		infraWantGaugeKeys(t, api, "kip", "rate_limits", "ts")
		if entry := api.gauge.Get("ghost"); entry != nil {
			t.Fatalf("no gauge entry may be created, got %v", entry)
		}
		row, err := d.GetMember("ghost")
		if err != nil || row != nil {
			t.Fatalf("no roster row may be created, got %v (%v)", row, err)
		}
	})

	t.Run("the next connect after a boundary mints a fresh anchor rather than inheriting the old one", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.onFirstConnect("kip")
		first := infraTestMember(t, d, "kip").SessionBootTS

		api.clearSessionBootTS("kip")
		api.onFirstConnect("kip")

		second := infraTestMember(t, d, "kip").SessionBootTS
		if second <= first {
			t.Fatalf("the new session must anchor later than %v, got %v", first, second)
		}
		if got := api.gauge.Get("kip")["boot_ts"]; got != second {
			t.Fatalf("the gauge anchor %v must be the durable one %v", got, second)
		}
	})
	t.Run("under a snapshot a start left behind, a stop boundary drops it so a later clobber refusal restores nothing", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")
		api.clearSessionBootTSForStart("kip")

		api.clearSessionBootTS("kip")
		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 0, 0, map[string]any{
			"rate_limits": map[string]any{}, "ts": 1700000100.0,
		})
	})
}

func TestClearSessionBootTSForStart(t *testing.T) {
	t.Run("under an anchored session, the start clears the same session state a stop does", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")

		api.clearSessionBootTSForStart("kip")

		infraWantSession(t, api, d, "kip", 0, 0, map[string]any{
			"rate_limits": map[string]any{}, "ts": 1700000100.0,
		})
	})

	t.Run("under a second start that finds nothing anchored, a clobber refusal leaves the session unanchored", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")
		api.clearSessionBootTSForStart("kip")

		api.clearSessionBootTSForStart("kip")
		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 0, 0, map[string]any{
			"rate_limits": map[string]any{}, "ts": 1700000100.0,
		})
	})

	t.Run("under a clobber refusal arriving while the start's clear is still writing, the refusal waits and restores the anchor", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")
		// The clear's durable half waits for the write connection, held here.
		letGo := windowHoldWriteConn(t, d)
		started := make(chan struct{})
		go func() {
			defer close(started)
			api.clearSessionBootTSForStart("kip")
		}()
		deadline := time.Now().Add(5 * time.Second)
		for api.gauge.Get("kip")["boot_ts"] != nil {
			if time.Now().After(deadline) {
				letGo()
				t.Fatalf("premise: the start's clear never reached its gauge write")
			}
			time.Sleep(time.Millisecond)
		}
		refused := make(chan struct{})
		go func() {
			defer close(refused)
			api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)
		}()
		select {
		case <-refused:
		case <-time.After(200 * time.Millisecond):
		}
		letGo()
		<-started
		<-refused

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, infraSeededGauge())
	})

	t.Run("under a gauge emptied by a re-exec, the durable anchor and claim are what a clobber refusal restores", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		if err := d.SetMemberSessionBootTS("kip", 1700000000); err != nil {
			t.Fatalf("SetMemberSessionBootTS: %v", err)
		}
		if err := d.SetMemberHandoverNoticedTS("kip", 1700000000); err != nil {
			t.Fatalf("SetMemberHandoverNoticedTS: %v", err)
		}

		api.clearSessionBootTSForStart("kip")
		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, map[string]any{
			"boot_ts": 1700000000.0,
		})
	})

	t.Run("under no anchored session, a clobber refusal afterwards leaves it unanchored", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)

		api.clearSessionBootTSForStart("kip")
		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 0, 0, nil)
	})
}

func TestRestoreRefusedStartAnchor(t *testing.T) {
	t.Run("under an agent that reconnected before the refusal, the original anchor wins and the claim taken on the reconnect moves with it", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraSeedAnchoredSession(t, api, d, "kip")
		api.clearSessionBootTSForStart("kip")
		api.onFirstConnect("kip")
		if got := infraTestMember(t, d, "kip").SessionBootTS; got <= 1700000000 {
			t.Fatalf("premise: the reconnect must mint a newer anchor, got %v", got)
		}
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent,
			`{"context_pct":12}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		if !api.claimHandoverNotice("kip", api.gauge.Get("kip")) {
			t.Fatalf("premise: the reconnected session must be granted its notice claim")
		}
		reported := api.gauge.Get("kip")

		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, map[string]any{
			"auto_compact_window": 400000,
			"boot_ts":             1700000000.0,
			"compaction_count":    3,
			"context_pct":         12.0,
			"context_pct_ts":      reported["context_pct_ts"],
			"rate_limits":         map[string]any{},
			"ts":                  reported["ts"],
		})
		if api.claimHandoverNotice("kip", api.gauge.Get("kip")) {
			t.Fatalf("the restored session must not be granted a second notice")
		}
	})

	t.Run("under a session never noticed whose reconnect then took the notice, the refusal moves that claim to the original anchor", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		if err := d.SetMemberSessionBootTS("kip", 1700000000); err != nil {
			t.Fatalf("SetMemberSessionBootTS: %v", err)
		}
		api.gauge.Set("kip", infraSeededGauge())
		api.clearSessionBootTSForStart("kip")
		api.onFirstConnect("kip")
		if !api.claimHandoverNotice("kip", api.gauge.Get("kip")) {
			t.Fatalf("premise: the reconnected session must be granted its notice claim")
		}

		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, infraSeededGauge())
		if api.claimHandoverNotice("kip", api.gauge.Get("kip")) {
			t.Fatalf("the restored session must not be granted a second notice")
		}
	})

	t.Run("under a stop receipt arriving first, the snapshot waits for the start's own refusal", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")
		api.clearSessionBootTSForStart("kip")

		api.restoreRefusedStartAnchor("kip", "stop", boolPtr(false), infraClobberReason)
		infraWantSession(t, api, d, "kip", 0, 0, map[string]any{
			"rate_limits": map[string]any{}, "ts": 1700000100.0,
		})
		api.restoreRefusedStartAnchor("kip", "start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, infraSeededGauge())
	})

	t.Run("under a legacy worker_start refusal, the anchor is restored", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		infraSeedAnchoredSession(t, api, d, "kip")
		api.clearSessionBootTSForStart("kip")

		api.restoreRefusedStartAnchor("kip", "worker_start", boolPtr(false), infraClobberReason)

		infraWantSession(t, api, d, "kip", 1700000000, 1700000000, infraSeededGauge())
	})
}

func TestOnLastDisconnect(t *testing.T) {
	t.Run("a member's live figure is folded into its durable banked figure and the live field is popped", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		api.onLastDisconnect("kip")

		apiWantValue(t, "session", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "offline",
			"cost":        nil,
			"banked_cost": 2.5,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})
		dashboard.wantFrames(map[string]any{
			"seq":   2,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   2,
				"deleted": false,
				"payload": map[string]any{
					"id":            "kip",
					"name":          "Kip",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "kip",
		})
	})

	t.Run("a worker's figure banks on the same edge and its presence delta is what the owner's list is given", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
		worker := apiTestAgentToken(t, api, "ow-abc123", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", worker, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		api.onLastDisconnect("ow-abc123")

		if got := infraTestMember(t, d, "ow-abc123").BankedCost; got != 2.5 {
			t.Fatalf("want the worker's 2.5 banked, got %v", got)
		}
		if _, present := api.telemetry.Get("ow-abc123")["cost"]; present {
			t.Fatalf("the live figure must be popped, entry = %v", api.telemetry.Get("ow-abc123"))
		}
		dashboard.wantFrames(apiTestWorkerDelta(3, "active", "server"))
	})

	t.Run("an edge that fires again banks nothing a second time", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		api.onLastDisconnect("kip")

		api.onLastDisconnect("kip")

		if row := apiTestSession(t, h, owner, "kip"); row["banked_cost"] != 2.5 {
			t.Fatalf("want 2.5 banked exactly once, got %v", row["banked_cost"])
		}
	})

	t.Run("a session that drops and resumes three times, once reporting the same figure again, ends with exactly its own cumulative figure banked, and the cockpit sum never moves on a drop", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		for _, cost := range []float64{1.5, 4, 4, 10} {
			infraTestReportCost(t, h, agent, cost)
			if got := infraTestCostSum(t, h, owner, "kip"); got != cost {
				t.Fatalf("after reporting %v the cockpit sums to %v", cost, got)
			}

			api.onLastDisconnect("kip")

			if got := infraTestCostSum(t, h, owner, "kip"); got != cost {
				t.Fatalf("the drop after %v moved the cockpit sum to %v", cost, got)
			}
		}
		if got := infraTestMember(t, d, "kip").BankedCost; got != 10 {
			t.Fatalf("want the session's 10 banked, got %v", got)
		}
	})
}

func TestPublishPresenceEdge(t *testing.T) {
	t.Run("a removed member, a released worker and an id nobody carries are all silent", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusReleased)
		if status, data := apiJSON(t, h, "DELETE", "/api/members/kip", owner, ""); status != 200 {
			t.Fatalf("dismiss: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		api.publishPresenceEdge("ow-abc123")
		api.publishPresenceEdge("kip")
		api.publishPresenceEdge("ghost")

		dashboard.wantFrames()
	})
}

func TestBankLiveCost(t *testing.T) {
	t.Run("a staff member's live figure moves into the durable column and the fold fans the member delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")
		subject := apiTestListen(t, api, "kip")

		api.bankLiveCost("kip")

		apiWantValue(t, "session", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "online",
			"cost":        nil,
			"banked_cost": 2.5,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})
		memberFrame := map[string]any{
			"seq":   2,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   2,
				"deleted": false,
				"payload": map[string]any{
					"id":            "kip",
					"name":          "Kip",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "kip",
		}
		dashboard.wantFrames(memberFrame)
		subject.wantFrames(memberFrame)
	})

	t.Run("a second fold on the same actor adds nothing, because the live figure is popped", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		api.bankLiveCost("kip")
		dashboard := apiTestListen(t, api, "")

		api.bankLiveCost("kip")

		if row := apiTestSession(t, h, owner, "kip"); row["banked_cost"] != 2.5 {
			t.Fatalf("want 2.5 banked exactly once, got %v", row["banked_cost"])
		}
		dashboard.wantFrames()
	})

	t.Run("two sessions' figures accumulate in the one durable column", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		api.bankLiveCost("kip")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":1.25}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		api.bankLiveCost("kip")

		if row := apiTestSession(t, h, owner, "kip"); row["banked_cost"] != 3.75 {
			t.Fatalf("want 3.75 banked, got %v", row["banked_cost"])
		}
	})

	t.Run("a worker banks into the same column without a member delta naming its id", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
		worker := apiTestAgentToken(t, api, "ow-abc123", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", worker, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		api.bankLiveCost("ow-abc123")

		if got := infraTestMember(t, d, "ow-abc123").BankedCost; got != 2.5 {
			t.Fatalf("want 2.5 banked, got %v", got)
		}
		if _, present := api.telemetry.Get("ow-abc123")["cost"]; present {
			t.Fatalf("the live figure must be popped, entry = %v", api.telemetry.Get("ow-abc123"))
		}
		dashboard.wantFrames()
	})

	t.Run("an id that resolves to neither kind keeps its live figure rather than destroying it", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		api.telemetry.Set("ghost", map[string]any{"cost": 2.5})
		dashboard := apiTestListen(t, api, "")

		api.bankLiveCost("ghost")

		if got := api.telemetry.Get("ghost")["cost"]; got != 2.5 {
			t.Fatalf("the live figure must survive, got %v", got)
		}
		dashboard.wantFrames()
	})

	t.Run("an actor with nothing live banks nothing and writes nothing", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		before := infraTestMember(t, d, "kip")
		dashboard := apiTestListen(t, api, "")

		api.bankLiveCost("kip")

		if !reflect.DeepEqual(infraTestMember(t, d, "kip"), before) {
			t.Fatalf("the row must be untouched:\n got %+v\nwant %+v", infraTestMember(t, d, "kip"), before)
		}
		dashboard.wantFrames()
	})

	t.Run("a fold whose roster row cannot be read banks nothing and keeps the live figure, so the next fold banks the session once", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.bankLiveCost("kip")
		infraTestReportCost(t, h, agent, 9)
		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 'unreadable' WHERE id = 'kip'`); err != nil {
			t.Fatalf("break the row: %v", err)
		}

		api.bankLiveCost("kip")

		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 0 WHERE id = 'kip'`); err != nil {
			t.Fatalf("mend the row: %v", err)
		}
		if got := infraTestMember(t, d, "kip").BankedCost; got != 4 {
			t.Fatalf("want only the earlier 4 banked, got %v", got)
		}
		api.bankLiveCost("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 9 {
			t.Fatalf("want the session's 9 banked, got %v", got)
		}
	})

	t.Run("a session that dropped mid-way banks only what it added since when it ends", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 9)

		api.bankLiveCost("kip")

		if got := infraTestMember(t, d, "kip").BankedCost; got != 9 {
			t.Fatalf("want the session's 9 banked, got %v", got)
		}
	})

	t.Run("a worker that dropped mid-task leaves with exactly its task's cumulative figure banked", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
		worker := apiTestAgentToken(t, api, "ow-abc123", "")
		infraTestReportCost(t, h, worker, 3)
		api.onLastDisconnect("ow-abc123")
		infraTestReportCost(t, h, worker, 5)

		api.bankLiveCost("ow-abc123")

		if got := infraTestMember(t, d, "ow-abc123").BankedCost; got != 5 {
			t.Fatalf("want the task's 5 banked, got %v", got)
		}
	})
}

func TestDropLiveCost(t *testing.T) {
	t.Run("the live figure is removed and reported back, leaving the rest of the entry standing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		got := api.dropLiveCost("kip")

		if got == nil || *got != 2.5 {
			t.Fatalf("want the 2.5 it removed, got %v", got)
		}
		if _, present := api.telemetry.Get("kip")["cost"]; present {
			t.Fatalf("the live figure must be gone, entry = %v", api.telemetry.Get("kip"))
		}
		apiWantValue(t, "session", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "offline",
			"cost":        nil,
			"banked_cost": nil,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "claude",
			"tokens":      nil,
		})
	})

	t.Run("an actor whose entry carries no live figure reports nothing removed", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		if got := api.dropLiveCost("kip"); got != nil {
			t.Fatalf("want nil, got %v", *got)
		}
		if account := api.telemetry.Get("kip")["account"]; account != "acct/x" {
			t.Fatalf("the rest of the entry must survive, account = %v", account)
		}
	})

	t.Run("an actor with no entry at all reports nothing removed", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		if got := api.dropLiveCost("ghost"); got != nil {
			t.Fatalf("want nil, got %v", *got)
		}
		if entry := api.telemetry.Get("ghost"); entry != nil {
			t.Fatalf("no entry may be created, got %v", entry)
		}
	})

	t.Run("dropping twice reports the figure once", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		first := api.dropLiveCost("kip")
		second := api.dropLiveCost("kip")

		if first == nil || *first != 2.5 {
			t.Fatalf("first drop: want 2.5, got %v", first)
		}
		if second != nil {
			t.Fatalf("second drop: want nil, got %v", *second)
		}
	})

	t.Run("after a mid-session bank the session's whole live figure is removed and reported back", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 6)

		got := api.dropLiveCost("kip")

		if got == nil {
			t.Fatal("want the 6 it removed, got nil")
		}
		if *got != 6 {
			t.Fatalf("want the 6 it removed, got %v", *got)
		}
		want := apiTestMonitoringSession("kip", "Kip", "")
		want["banked_cost"] = 4
		apiWantBody(t, apiTestSession(t, h, owner, "kip"), want)
	})
}

func TestHandleResetCostApiMembersMemberIdCostResetPost(t *testing.T) {
	t.Run("the live figure alone is cleared, answered as the receipt of what was destroyed, and fanned to the member's watchers", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")
		subject := apiTestListen(t, api, "kip")
		bystander := apiTestListen(t, api, "mira")

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        2.5,
			"cleared_banked_cost": nil,
		})
		apiWantValue(t, "session", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "online",
			"cost":        nil,
			"banked_cost": nil,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})
		memberFrame := map[string]any{
			"seq":   2,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   2,
				"deleted": false,
				"payload": map[string]any{
					"id":            "kip",
					"name":          "Kip",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		}
		dashboard.wantFrames(memberFrame, map[string]any{
			"seq":   3,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "kip",
				"epoch":   3,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
		subject.wantFrames(memberFrame)
		bystander.wantFrames()
	})

	t.Run("a reset mid-session answers the figures the cockpit showed, and only what the session spends afterwards is banked across a station crash", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 3)
		api.onLastDisconnect("kip")
		infraTestReportWaking(t, h, agent)
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 6)

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("reset: want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        6,
			"cleared_banked_cost": 3,
		})
		apiWantBody(t, apiTestSession(t, h, owner, "kip"), apiTestMonitoringSession("kip", "Kip", ""))
		next, h, _, _ := apiTestStackOn(t, d, true)
		agent = apiTestAgentToken(t, next, "kip", "")
		infraTestReportCost(t, h, agent, 7)
		next.onLastDisconnect("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 1 {
			t.Fatalf("want the 1 spent since the reset banked, got %v", got)
		}
	})

	t.Run("a reset mid-session starts the total from zero, and it keeps accumulating across a dropped stream, a second reset and a restart", func(t *testing.T) {
		for _, id := range []string{"kip", "ow-abc123"} {
			api, h, d, owner := newAPITestServer(t)
			if id == "ow-abc123" {
				apiTestWorkerFixture(t, h, d, owner, id, WorkerStatusActive)
			}
			agent := apiTestAgentToken(t, api, id, "")
			wantTotal := func(when string, want float64) {
				t.Helper()
				if got := infraTestCostSum(t, h, owner, id); got != want {
					t.Fatalf("%s %s: want a total of %v, got %v", id, when, want, got)
				}
			}
			reset := func() map[string]any {
				t.Helper()
				status, data := apiJSON(t, h, "POST", "/api/members/"+id+"/cost/reset", owner, "")
				if status != 200 {
					t.Fatalf("reset: want 200, got %d (%v)", status, data)
				}
				return data
			}
			infraTestReportCost(t, h, agent, 40)
			reset()
			infraTestReportCost(t, h, agent, 41)
			wantTotal("after the reset", 1)
			api.onLastDisconnect(id)
			wantTotal("while the stream is down", 1)
			infraTestReportCost(t, h, agent, 43)
			wantTotal("once the stream is back", 3)
			apiWantBody(t, reset(), map[string]any{
				"member_id":           id,
				"cleared_cost":        3,
				"cleared_banked_cost": nil,
			})
			infraTestReportCost(t, h, agent, 45)
			wantTotal("after the second reset", 2)
			api.onLastDisconnect(id)
			infraTestReportWaking(t, h, agent)
			infraTestReportCost(t, h, agent, 5)
			wantTotal("in the next session", 7)
		}
	})

	t.Run("the durable figure a finished session banked is cleared and returned as the receipt", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		apiEventsStream(t, h, agent, "").stop()
		if row := apiTestSession(t, h, owner, "kip"); row["banked_cost"] != 2.5 {
			t.Fatalf("premise: the session must have banked 2.5, got %v", row)
		}

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        nil,
			"cleared_banked_cost": 2.5,
		})
		apiWantValue(t, "session", any(apiTestSession(t, h, owner, "kip")), map[string]any{
			"id":          "kip",
			"name":        "Kip",
			"presence":    "offline",
			"cost":        nil,
			"banked_cost": nil,
			"account":     "",
			"context_pct": nil,
			"effort":      "",
			"machine":     "",
			"model":       "",
			"role":        "",
			"runtime":     "",
			"tokens":      nil,
		})
	})

	t.Run("clearing one actor leaves the account's own accumulator exactly where it was", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        2.5,
			"cleared_banked_cost": nil,
		})
		apiWantValue(t, "account", any(apiTestAccount(t, h, owner, "acct/x")), map[string]any{
			"account":       "acct/x",
			"display_name":  "acct/x",
			"cost":          2.5,
			"machine":       "",
			"five_hour":     nil,
			"seven_day":     nil,
			"limit_reached": nil,
		})
	})

	t.Run("an id that is neither a member nor a worker answers 404 and destroys nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/members/ghost/cost/reset", owner, "")

		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "member 'ghost' not found")
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != 2.5 {
			t.Fatalf("no other actor may be touched, kip cost = %v", row["cost"])
		}
		dashboard.wantFrames()
	})

	t.Run("an admin_agent identity is refused 403 because this row is owner-only, and the figure survives", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", admin, "")

		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must destroy nothing, kip cost = %v", row["cost"])
		}
		dashboard.wantFrames()
	})

	t.Run("a request without a credential is refused 401 and the figure survives", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", "", "")

		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must destroy nothing, kip cost = %v", row["cost"])
		}
		dashboard.wantFrames()
	})

	t.Run("the request body is ignored, so a malformed one still clears the figure", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "{{{")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        2.5,
			"cleared_banked_cost": nil,
		})
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != nil {
			t.Fatalf("the figure must be gone, kip cost = %v", row["cost"])
		}
	})

	t.Run("a dismissed staff member's banked cost is cleared and returned as the receipt", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		apiEventsStream(t, h, agent, "").stop()
		if status, data := apiJSON(t, h, "DELETE", "/api/members/kip", owner, ""); status != 200 {
			t.Fatalf("dismiss: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "kip",
			"cleared_cost":        nil,
			"cleared_banked_cost": 2.5,
		})
		if n := windowCount(t, d, `SELECT COUNT(*) FROM member WHERE id = 'kip' AND banked_cost = 0`); n != 1 {
			t.Fatalf("kip's banked cost must be 0 after the reset")
		}
		dashboard.wantFrames(map[string]any{
			"seq":   5,
			"topic": "member",
			"op":    "remove",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   5,
				"deleted": true,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		}, map[string]any{
			"seq":   6,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "kip",
				"epoch":   6,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
	})

	t.Run("a released worker's banked cost is cleared and returned as the receipt", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusReleased)
		if err := d.AddMemberBankedCost("ow-abc123", 4, 0); err != nil {
			t.Fatalf("AddMemberBankedCost: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/members/ow-abc123/cost/reset", owner, "")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"member_id":           "ow-abc123",
			"cleared_cost":        nil,
			"cleared_banked_cost": 4.0,
		})
		if n := windowCount(t, d, `SELECT COUNT(*) FROM member WHERE id = 'ow-abc123' AND banked_cost = 0`); n != 1 {
			t.Fatalf("the worker's banked cost must be 0 after the reset")
		}
		dashboard.wantFrames(map[string]any{
			"seq":   2,
			"topic": "member",
			"op":    "remove",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::ow-abc123",
				"epoch":   2,
				"deleted": true,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		}, map[string]any{
			"seq":   3,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "ow-abc123",
				"epoch":   3,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": a member dismissed after the handler read it is still cleared and its banked cost returned", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			if err := d.AddMemberBankedCost("kip", 4, 0); err != nil {
				t.Fatalf("AddMemberBankedCost: %v", err)
			}
			hook.execAfterRead(t, path, "FROM member WHERE id",
				`UPDATE member SET roster_status = 'removed' WHERE id = 'kip'`)

			status, data := windowJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, "")

			hook.wantFiredOnce(t)
			if status != http.StatusOK {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			apiWantBody(t, data, map[string]any{
				"member_id":           "kip",
				"cleared_cost":        nil,
				"cleared_banked_cost": 4.0,
			})
			if n := windowCount(t, d, `SELECT COUNT(*) FROM member WHERE id = 'kip' AND banked_cost = 0`); n != 1 {
				t.Fatalf("kip's banked cost must be 0 after the reset")
			}
		})
	}
}

func TestAccrueAccountSpend(t *testing.T) {
	t.Run("only the increase over the last credited report is added to the account card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		for _, report := range []string{
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`,
			`{"cost":4,"account":"acct/x","runtime":"claude"}`,
		} {
			if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, report); status != 200 {
				t.Fatalf("telemetry %s: want 200, got %d (%v)", report, status, data)
			}
		}

		apiWantValue(t, "account", any(apiTestAccount(t, h, owner, "acct/x")), map[string]any{
			"account":       "acct/x",
			"display_name":  "acct/x",
			"cost":          4.0,
			"machine":       "",
			"five_hour":     nil,
			"seven_day":     nil,
			"limit_reached": nil,
		})
	})

	t.Run("a report lower than the last is a session counting from zero, so its whole figure is new spend", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		for _, report := range []string{
			`{"cost":4,"account":"acct/x","runtime":"claude"}`,
			`{"cost":1,"account":"acct/x","runtime":"claude"}`,
		} {
			if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, report); status != 200 {
				t.Fatalf("telemetry %s: want 200, got %d (%v)", report, status, data)
			}
		}

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 5.0 {
			t.Fatalf("want 5 on the card, got %v", row["cost"])
		}
	})

	t.Run("re-reporting the same cumulative figure credits nothing twice", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		for i := 0; i < 3; i++ {
			if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
				`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
				t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
			}
		}

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("want 2.5 on the card, got %v", row["cost"])
		}
	})

	t.Run("the credit follows the account the report named, and a reporter that names none makes no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		nameless := apiTestAgentToken(t, api, "mira", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", nameless, `{"cost":9}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("the named account must keep its 2.5, got %v", row["cost"])
		}
		if row := apiTestAccount(t, h, owner, ""); row != nil {
			t.Fatalf("an unnamed account must not become a card, got %v", row)
		}
	})

	t.Run("an entry the ingest never gave a numeric cost credits nothing at all", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)

		api.accrueAccountSpend("kip", map[string]any{"account": "acct/x"})
		api.accrueAccountSpend("kip", map[string]any{"cost": 2.5})

		if row := apiTestAccount(t, h, owner, "acct/x"); row != nil {
			t.Fatalf("no card may be created, got %v", row)
		}
	})

	for _, c := range []struct {
		name          string
		beforeRestart func(t *testing.T, h http.Handler, owner, agent string)
		want          float64
	}{
		{name: "a session that runs through a station restart is credited once", want: 11,
			beforeRestart: func(*testing.T, http.Handler, string, string) {}},
		{name: "a member reset while running, then a station restart, leaves the account at what the session spent", want: 13,
			beforeRestart: func(t *testing.T, h http.Handler, owner, agent string) {
				if status, data := apiJSON(t, h, "POST", "/api/members/kip/cost/reset", owner, ""); status != 200 {
					t.Fatalf("reset: want 200, got %d (%v)", status, data)
				}
				infraTestReportAccountCost(t, h, agent, 12)
			}},
	} {
		t.Run(c.name, func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, "kip", "")
			infraTestReportAccountCost(t, h, agent, 10)
			c.beforeRestart(t, h, owner, agent)

			api.bankAllLiveCosts()
			next, h, _, _ := apiTestStackOn(t, d, true)
			infraTestReportAccountCost(t, h, apiTestAgentToken(t, next, "kip", ""), c.want)

			if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != c.want {
				t.Fatalf("want %v on the card, got %v", c.want, row["cost"])
			}
		})
	}

	t.Run("a credential replaced within a session credits only the increase", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		infraTestReportAccountCost(t, h, infraTestPreviousSessionToken(t, api, "kip"), 4)

		infraTestReportAccountCost(t, h, apiTestAgentToken(t, api, "kip", ""), 5)

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 5.0 {
			t.Fatalf("want 5 on the card, got %v", row["cost"])
		}
	})

	t.Run("a report whose roster row cannot be read is credited by the next one", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		infraTestReportAccountCost(t, h, apiTestAgentToken(t, api, "kip", ""), 10)
		api.bankAllLiveCosts()
		next, h, _, _ := apiTestStackOn(t, d, true)
		agent := apiTestAgentToken(t, next, "kip", "")
		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 'unreadable' WHERE id = 'kip'`); err != nil {
			t.Fatalf("break the row: %v", err)
		}
		infraTestReportAccountCost(t, h, agent, 11)
		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 0 WHERE id = 'kip'`); err != nil {
			t.Fatalf("mend the row: %v", err)
		}

		infraTestReportAccountCost(t, h, agent, 12)

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 12.0 {
			t.Fatalf("want 12 on the card, got %v", row["cost"])
		}
	})
}

func TestStartAccountSpendSession(t *testing.T) {
	t.Run("the next report after a session start is credited whole rather than as an increase", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		api.startAccountSpendSession("kip", 0)

		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 5.0 {
			t.Fatalf("want 5 on the card, got %v", row["cost"])
		}
	})

	t.Run("without the boundary the same repeated figure is credited once", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")

		for i := 0; i < 2; i++ {
			if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
				`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
				t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
			}
		}

		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("want 2.5 on the card, got %v", row["cost"])
		}
	})

	t.Run("the boundary a waking report announces is the one the member's own route reaches", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		previous := infraTestPreviousSessionToken(t, api, "kip")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", previous,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/self/waking", agent, ""); status != 200 {
			t.Fatalf("report waking: want 200, got %d (%v)", status, data)
		}

		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 5.0 {
			t.Fatalf("want 5 on the card, got %v", row["cost"])
		}
	})

	for _, c := range []struct {
		previous     float64
		beforeWaking []float64
		last, want   float64
	}{
		{previous: 0, beforeWaking: []float64{1}, last: 3, want: 3},
		{previous: 4, beforeWaking: []float64{1}, last: 3, want: 7},
		{previous: 4, beforeWaking: []float64{5}, last: 6, want: 10},
		{previous: 4, beforeWaking: []float64{5, 6}, last: 7, want: 11},
	} {
		t.Run(fmt.Sprintf("a new session that reports %v before its waking report is credited once on top of the previous session's %v", c.beforeWaking, c.previous), func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			if c.previous > 0 {
				infraTestReportAccountCost(t, h, infraTestPreviousSessionToken(t, api, "kip"), c.previous)
			}
			agent := apiTestAgentToken(t, api, "kip", "")
			for _, cost := range c.beforeWaking {
				infraTestReportAccountCost(t, h, agent, cost)
			}

			infraTestReportWaking(t, h, agent)
			infraTestReportWaking(t, h, agent)

			infraTestReportAccountCost(t, h, agent, c.last)
			if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != c.want {
				t.Fatalf("want %v on the card, got %v", c.want, row["cost"])
			}
		})
	}

	t.Run("an actor with no baseline to forget keeps its entry and its live figure exactly as they were", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent, `{"cost":2.5}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		before := api.telemetry.Get("kip")

		api.startAccountSpendSession("kip", 0)
		api.startAccountSpendSession("ghost", 0)

		if !reflect.DeepEqual(api.telemetry.Get("kip"), before) {
			t.Fatalf("the entry must be untouched:\n got %v\nwant %v", api.telemetry.Get("kip"), before)
		}
		if entry := api.telemetry.Get("ghost"); entry != nil {
			t.Fatalf("no entry may be created, got %v", entry)
		}
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != 2.5 {
			t.Fatalf("the live figure must survive, got %v", row["cost"])
		}
	})
}

func TestStartCostSession(t *testing.T) {
	t.Run("a new session whose figure is no lower than the last one's is banked whole on top of it", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")

		infraTestReportWaking(t, h, agent)

		infraTestReportCost(t, h, agent, 6)
		api.onLastDisconnect("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 10 {
			t.Fatalf("want 4 + 6 banked, got %v", got)
		}
	})

	t.Run("what the previous session left unbanked is banked before the new session counts from zero", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		previous := infraTestPreviousSessionToken(t, api, "kip")
		infraTestReportCost(t, h, previous, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, previous, 7)
		agent := apiTestAgentToken(t, api, "kip", "")

		infraTestReportWaking(t, h, agent)

		if got := infraTestMember(t, d, "kip").BankedCost; got != 7 {
			t.Fatalf("want the previous session's 7 banked, got %v", got)
		}
		infraTestReportCost(t, h, agent, 2)
		api.onLastDisconnect("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 9 {
			t.Fatalf("want 7 + 2 banked, got %v", got)
		}
	})

	for _, c := range []struct {
		first, sumAfterWaking, banked float64
	}{
		{first: 0.5, sumAfterWaking: 4.5, banked: 6},
		{first: 5, sumAfterWaking: 9, banked: 10},
	} {
		t.Run(fmt.Sprintf("a new session that reports %v before its waking report is counted once on top of the previous session", c.first), func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			previous := infraTestPreviousSessionToken(t, api, "kip")
			infraTestReportCost(t, h, previous, 4)
			api.onLastDisconnect("kip")
			agent := apiTestAgentToken(t, api, "kip", "")
			infraTestReportCost(t, h, agent, c.first)

			infraTestReportWaking(t, h, agent)

			if got := infraTestCostSum(t, h, owner, "kip"); got != c.sumAfterWaking {
				t.Fatalf("after the waking report the cockpit sums to %v, want %v", got, c.sumAfterWaking)
			}
			infraTestReportCost(t, h, agent, c.banked-4)
			api.onLastDisconnect("kip")
			if got := infraTestMember(t, d, "kip").BankedCost; got != c.banked {
				t.Fatalf("want %v banked, got %v", c.banked, got)
			}
		})
	}

	t.Run("a station crash after a waking report measures the new session from zero", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportWaking(t, h, agent)
		infraTestReportCost(t, h, agent, 5)

		next, h, _, _ := apiTestStackOn(t, d, true)
		agent = apiTestAgentToken(t, next, "kip", "")
		infraTestReportCost(t, h, agent, 6)
		next.onLastDisconnect("kip")

		if got := infraTestMember(t, d, "kip").BankedCost; got != 10 {
			t.Fatalf("want 4 + the new session's 6 banked, got %v", got)
		}
	})
}

func TestSettleCostBaseline(t *testing.T) {
	t.Run("a session that keeps reporting through a station crash is banked exactly its cumulative figure", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 7)
		infraTestReportCost(t, h, agent, 9)

		next, h, _, _ := apiTestStackOn(t, d, true)
		agent = apiTestAgentToken(t, next, "kip", "")
		infraTestReportCost(t, h, agent, 10)

		if got := infraTestCostSum(t, h, owner, "kip"); got != 10 {
			t.Fatalf("right after the crash the cockpit sums to %v, want the 10 reported", got)
		}
		infraTestReportCost(t, h, agent, 12)
		next.onLastDisconnect("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 12 {
			t.Fatalf("want the session's 12 banked, got %v", got)
		}
	})

	t.Run("a session that ended during a station crash loses only what it reported after its last bank", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 9)

		next, h, _, _ := apiTestStackOn(t, d, true)
		agent = apiTestAgentToken(t, next, "kip", "")
		infraTestReportCost(t, h, agent, 3)
		next.onLastDisconnect("kip")

		if got := infraTestMember(t, d, "kip").BankedCost; got != 7 {
			t.Fatalf("want 4 + the new session's 3 banked, got %v", got)
		}
	})

	t.Run("a new session told apart by its lower figure is not measured against the old baseline after a crash", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		infraTestReportCost(t, h, agent, 1)

		next, h, _, _ := apiTestStackOn(t, d, true)
		agent = apiTestAgentToken(t, next, "kip", "")
		infraTestReportCost(t, h, agent, 5)
		next.onLastDisconnect("kip")

		if got := infraTestMember(t, d, "kip").BankedCost; got != 9 {
			t.Fatalf("want 4 + the new session's 5 banked, got %v", got)
		}
	})

	t.Run("a report whose roster row cannot be read leaves the session's baseline alone, so nothing already banked is banked again", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 4)
		api.onLastDisconnect("kip")
		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 'unreadable' WHERE id = 'kip'`); err != nil {
			t.Fatalf("break the row: %v", err)
		}

		infraTestReportCost(t, h, agent, 6)

		if _, err := d.wdb.Exec(`UPDATE member SET waking_since = 0 WHERE id = 'kip'`); err != nil {
			t.Fatalf("mend the row: %v", err)
		}
		api.onLastDisconnect("kip")
		if got := infraTestMember(t, d, "kip").BankedCost; got != 6 {
			t.Fatalf("want the session's 6 banked, got %v", got)
		}
	})

	t.Run("a session first seen by a fresh station is counted from zero", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		api.onFirstConnect("kip")
		agent := apiTestAgentToken(t, api, "kip", "")
		infraTestReportCost(t, h, agent, 2)

		api.onLastDisconnect("kip")

		if got := infraTestMember(t, d, "kip").BankedCost; got != 2 {
			t.Fatalf("want 2 banked, got %v", got)
		}
	})
}

func TestBankAllLiveCosts(t *testing.T) {
	t.Run("every actor's unbanked figure is banked whether or not it is connected, and a second pass adds nothing", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestWorkerFixture(t, h, d, owner, "ow-abc123", WorkerStatusActive)
		infraTestReportCost(t, h, apiTestAgentToken(t, api, "kip", ""), 4)
		infraTestReportCost(t, h, apiTestAgentToken(t, api, "ow-abc123", ""), 3)

		api.bankAllLiveCosts()
		api.bankAllLiveCosts()

		if got := infraTestMember(t, d, "kip").BankedCost; got != 4 {
			t.Fatalf("want kip's 4 banked once, got %v", got)
		}
		if got := infraTestMember(t, d, "ow-abc123").BankedCost; got != 3 {
			t.Fatalf("want the worker's 3 banked once, got %v", got)
		}
	})
}

func TestHandleResetAccountCostApiAccountsCostResetPost(t *testing.T) {
	t.Run("the account's own accumulator is cleared, receipted, and every actor's figure is left alone", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")
		bystander := apiTestListen(t, api, "mira")

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"acct/x"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"account":      "acct/x",
			"cleared_cost": 2.5,
		})
		apiWantValue(t, "account", any(apiTestAccount(t, h, owner, "acct/x")), map[string]any{
			"account":       "acct/x",
			"display_name":  "acct/x",
			"cost":          nil,
			"machine":       "",
			"five_hour":     nil,
			"seven_day":     nil,
			"limit_reached": nil,
		})
		if row := apiTestSession(t, h, owner, "kip"); row["cost"] != 2.5 || row["banked_cost"] != nil {
			t.Fatalf("clearing the account must not move the actor's figures, kip = %v", row)
		}
		dashboard.wantFrames(map[string]any{
			"seq":   3,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "acct/x",
				"epoch":   3,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
		bystander.wantFrames()
	})

	t.Run("pressing it again is 200 with nothing to clear rather than an error", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		if status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"acct/x"}`); status != 200 {
			t.Fatalf("first press: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"acct/x"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"account":      "acct/x",
			"cleared_cost": nil,
		})
	})

	t.Run("an account tag nothing ever reported is 200 with nothing cleared and no row is created", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"acct/ghost"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"account":      "acct/ghost",
			"cleared_cost": nil,
		})
		if row := apiTestAccount(t, h, owner, "acct/ghost"); row != nil {
			t.Fatalf("an unreported account must not become a card, got %v", row)
		}
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("the reported account must be untouched, got %v", row)
		}
	})

	t.Run("a blank account is refused 422 and nothing is cleared", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, `{"account":"   "}`)

		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "account cannot be blank")
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must clear nothing, got %v", row)
		}
		dashboard.wantFrames()
	})

	t.Run("a body that is not JSON is refused 422 by the wire layer and nothing is cleared", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", owner, "{{{")

		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"invalid request body: the arguments are not valid JSON.")
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must clear nothing, got %v", row)
		}
		dashboard.wantFrames()
	})

	t.Run("an admin_agent identity is refused 403 because this row is owner-only, and the figure survives", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", admin, `{"account":"acct/x"}`)

		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must clear nothing, got %v", row)
		}
		dashboard.wantFrames()
	})

	t.Run("a request without a credential is refused 401 and the figure survives", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", agent,
			`{"cost":2.5,"account":"acct/x","runtime":"claude"}`); status != 200 {
			t.Fatalf("telemetry: want 200, got %d (%v)", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/accounts/cost/reset", "", `{"account":"acct/x"}`)

		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		if row := apiTestAccount(t, h, owner, "acct/x"); row["cost"] != 2.5 {
			t.Fatalf("a refused reset must clear nothing, got %v", row)
		}
		dashboard.wantFrames()
	})
}

func TestNonZeroCost(t *testing.T) {
	t.Run("zero is not put on the wire at all", func(t *testing.T) {
		if got := nonZeroCost(0); got != nil {
			t.Fatalf("want nil, got %v", *got)
		}
	})

	t.Run("any other figure comes back as the value itself", func(t *testing.T) {
		for _, want := range []float64{2.5, 0.0001, -3} {
			got := nonZeroCost(want)
			if got == nil {
				t.Fatalf("nonZeroCost(%v): want the figure, got nil", want)
			}
			if *got != want {
				t.Fatalf("nonZeroCost(%v) = %v", want, *got)
			}
		}
	})
}

func TestPublishMonitoringSignal(t *testing.T) {
	t.Run("the invalidation is fanned to the owner cockpit alone, naming the actor and the trigger", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		subject := apiTestListen(t, api, "kip")
		bystander := apiTestListen(t, api, "mira")

		api.publishMonitoringSignal("kip", "owner")

		dashboard.wantFrames(map[string]any{
			"seq":   1,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "kip",
				"epoch":   1,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
		subject.wantFrames()
		bystander.wantFrames()
	})

	t.Run("an account tag is fanned under the same signal, and two calls are two frames", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		api.publishMonitoringSignal("acct/x", triggerServer)
		api.publishMonitoringSignal("acct/x", "kip")

		dashboard.wantFrames(map[string]any{
			"seq":   1,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "acct/x",
				"epoch":   1,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "server",
		}, map[string]any{
			"seq":   2,
			"topic": "monitoring",
			"op":    "signal",
			"data": map[string]any{
				"entity":  "monitoring",
				"key":     "acct/x",
				"epoch":   2,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "kip",
		})
	})
}

func TestRpcError(t *testing.T) {
	t.Run("the error envelope is written as a 200 JSON body carrying the id, the code and the message", func(t *testing.T) {
		w := httptest.NewRecorder()

		rpcError(w, 7, rpcInvalidRequest, "invalid request: method must be a string")

		if w.Code != 200 {
			t.Fatalf("want 200, got %d", w.Code)
		}
		if got := w.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("want application/json, got %q", got)
		}
		if got := w.Body.String(); got != `{"error":{"code":-32600,"message":"invalid request: method must be a string"},"id":7,"jsonrpc":"2.0"}` {
			t.Fatalf("body = %s", got)
		}
	})

	t.Run("an id the caller never sent is written as null rather than dropped", func(t *testing.T) {
		w := httptest.NewRecorder()

		rpcError(w, nil, rpcParseError, "parse error: body is not valid JSON")

		if got := w.Body.String(); got != `{"error":{"code":-32700,"message":"parse error: body is not valid JSON"},"id":null,"jsonrpc":"2.0"}` {
			t.Fatalf("body = %s", got)
		}
	})
}

func TestRpcResult(t *testing.T) {
	t.Run("the result envelope is written as a 200 JSON body carrying the id and the result", func(t *testing.T) {
		w := httptest.NewRecorder()

		rpcResult(w, "a", map[string]any{"protocolVersion": mcpProtocolVersion})

		if w.Code != 200 {
			t.Fatalf("want 200, got %d", w.Code)
		}
		if got := w.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("want application/json, got %q", got)
		}
		if got := w.Body.String(); got != `{"id":"a","jsonrpc":"2.0","result":{"protocolVersion":"2025-06-18"}}` {
			t.Fatalf("body = %s", got)
		}
	})

	t.Run("an empty result is written as an empty object, not as null", func(t *testing.T) {
		w := httptest.NewRecorder()

		rpcResult(w, 2, map[string]any{})

		if got := w.Body.String(); got != `{"id":2,"jsonrpc":"2.0","result":{}}` {
			t.Fatalf("body = %s", got)
		}
	})
}

// codex-rs/tools/src/json_schema/compaction.rs MAX_COMPACT_TOOL_SCHEMA_BYTES
// (codex rust-v0.154.0): a larger input schema has every description stripped.
const codexCompactToolSchemaMaxBytes = 5000

var jsonSchemaTypeNames = map[string]bool{
	"string": true, "number": true, "integer": true, "boolean": true,
	"object": true, "array": true, "null": true,
}

func untypedSchemaPaths(path string, schema map[string]any) []string {
	var found []string
	composed := false
	if _, ok := schema["$ref"]; ok {
		composed = true
	}
	for _, key := range []string{"anyOf", "oneOf", "allOf"} {
		branches, ok := schema[key].([]any)
		if !ok {
			continue
		}
		composed = true
		for i, raw := range branches {
			branch, _ := raw.(map[string]any)
			found = append(found, untypedSchemaPaths(fmt.Sprintf("%s.%s[%d]", path, key, i), branch)...)
		}
	}
	if !composed && !validSchemaType(schema["type"]) {
		found = append(found, path)
	}
	for _, key := range []string{"properties", "$defs", "definitions"} {
		children, _ := schema[key].(map[string]any)
		for child, raw := range children {
			sub, _ := raw.(map[string]any)
			found = append(found, untypedSchemaPaths(path+"."+child, sub)...)
		}
	}
	for _, key := range []string{"items", "additionalProperties"} {
		if sub, ok := schema[key].(map[string]any); ok {
			found = append(found, untypedSchemaPaths(path+"."+key, sub)...)
		}
	}
	sort.Strings(found)
	return found
}

func validSchemaType(value any) bool {
	switch v := value.(type) {
	case string:
		return jsonSchemaTypeNames[v]
	case []any:
		if len(v) == 0 {
			return false
		}
		for _, item := range v {
			name, _ := item.(string)
			if !jsonSchemaTypeNames[name] {
				return false
			}
		}
		return true
	}
	return false
}

func TestMcpCatalogTools(t *testing.T) {
	t.Run("the frozen catalog is served whole, every descriptor carrying exactly a name, a description and an input schema whose parameters are all typed and which fits the Codex compaction limit", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		tools, err := api.mcpCatalogTools()

		if err != nil {
			t.Fatalf("mcpCatalogTools: %v", err)
		}
		if len(tools) == 0 {
			t.Fatal("the frozen catalog is empty")
		}
		names := []string{}
		seen := map[string]bool{}
		for i, raw := range tools {
			tool, ok := raw.(map[string]any)
			if !ok {
				t.Fatalf("descriptor %d is not an object: %#v", i, raw)
			}
			apiWantValue(t, fmt.Sprintf("tool[%d]", i), any(tool), map[string]any{
				"name":        apiAnyString,
				"description": apiAnyString,
				"inputSchema": tool["inputSchema"],
			})
			schema, ok := tool["inputSchema"].(map[string]any)
			if !ok || schema["type"] != "object" {
				t.Fatalf("descriptor %d has no object input schema: %#v", i, tool["inputSchema"])
			}
			name, _ := tool["name"].(string)
			for _, where := range untypedSchemaPaths(name, schema) {
				t.Errorf("%s declares no valid type, so Codex clears its description", where)
			}
			encoded, err := json.Marshal(schema)
			if err != nil {
				t.Fatalf("%s: marshal input schema: %v", name, err)
			}
			if len(encoded) > codexCompactToolSchemaMaxBytes {
				t.Errorf("%s input schema is %d bytes, over the %d Codex keeps descriptions for",
					name, len(encoded), codexCompactToolSchemaMaxBytes)
			}
			if seen[name] {
				t.Fatalf("%q is listed twice", name)
			}
			seen[name] = true
			names = append(names, name)
		}
		if names[0] != "get_version" {
			t.Fatalf("the catalog order moved: first %q", names[0])
		}
		apiWantValue(t, "get_version", tools[0], map[string]any{
			"name": "get_version",
			"description": "Read the build identity this station is RUNNING: version, git sha, git time and the MCP catalog hash, " +
				"plus the cached update status and `update_checked_ok_at`, the time that update check last SUCCEEDED " +
				"(absent = it never has, so `update_available: false` is not evidence of being up to date). " +
				"Settle whether something is deployed by git sha ancestry, never by the version string.",
			"inputSchema": map[string]any{"type": "object", "properties": map[string]any{}},
		})
	})

	t.Run("submit_plan's served description still carries the sentence that says resubmitting destroys unfinished steps' notes", func(t *testing.T) {
		// The warning is the only place an agent is told that a resubmit is
		// destructive, and the plan route accepts one without asking again —
		// so the sentence going missing costs a working note, silently. It is
		// asserted on the SERVED descriptor, not on spec/openapi.json, because
		// that is what an agent is handed.
		const warning = "Resubmitting permanently deletes every unfinished step that is not kept (see below), together with its working note; deleted notes cannot be recovered."
		api, _, _, _ := newAPITestServer(t)

		tools, err := api.mcpCatalogTools()
		if err != nil {
			t.Fatalf("mcpCatalogTools: %v", err)
		}
		for _, raw := range tools {
			tool, ok := raw.(map[string]any)
			if !ok || tool["name"] != "submit_plan" {
				continue
			}
			description, _ := tool["description"].(string)
			if !strings.Contains(description, warning) {
				t.Fatalf("submit_plan description lost the unfinished-note warning: %q", description)
			}
			return
		}
		t.Fatal("the served catalog has no submit_plan tool at all — no agent can reach the plan route, " +
			"which is a larger failure than the missing warning")
	})

	t.Run("the descriptors are the same list tools/list serves an owner", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)

		tools, err := api.mcpCatalogTools()
		if err != nil {
			t.Fatalf("mcpCatalogTools: %v", err)
		}
		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		result, _ := data["result"].(map[string]any)
		apiWantValue(t, "tools/list", result["tools"], tools)
	})

	t.Run("an owner's tools/list still covers the frozen catalog when the disk root has none", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		wantTools, err := api.mcpCatalogTools()
		if err != nil {
			t.Fatalf("mcpCatalogTools: %v", err)
		}
		api.root = assetRoot(t.TempDir())

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		result, _ := data["result"].(map[string]any)
		tools, ok := result["tools"].([]any)
		if !ok {
			t.Fatalf("want the embedded catalog descriptors, got %#v", result["tools"])
		}
		apiWantValue(t, "embedded catalog", tools, wantTools)
		first, _ := tools[0].(map[string]any)
		if first["name"] != "get_version" {
			t.Fatalf("the catalog order moved: first %#v", first["name"])
		}
	})
}

func apiMCPListedNames(t *testing.T, h http.Handler, credential string) []string {
	t.Helper()
	status, data := apiMCP(t, h, credential, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	if status != 200 {
		t.Fatalf("tools/list: want 200, got %d (%v)", status, data)
	}
	result, _ := data["result"].(map[string]any)
	tools, ok := result["tools"].([]any)
	if !ok {
		t.Fatalf("tools/list result carries no tools array: %v", result)
	}
	names := make([]string, 0, len(tools))
	for i, raw := range tools {
		tool, isObj := raw.(map[string]any)
		if !isObj {
			t.Fatalf("descriptor %d is not an object: %#v", i, raw)
		}
		name, _ := tool["name"].(string)
		if name == "" {
			t.Fatalf("every descriptor must be named, got %v", tool)
		}
		names = append(names, name)
	}
	return names
}

func TestToolsVisibleTo(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	tools, err := api.mcpCatalogTools()
	if err != nil {
		t.Fatalf("mcpCatalogTools: %v", err)
	}

	for _, tc := range []struct {
		principal principalClass
		listed    []string
		hidden    []string
	}{
		{
			principal: principalMachine,
			listed:    []string{"get_version", "get_task", "post_chat", "report_waking"},
			hidden:    []string{"create_task", "update_step_status", "update_settings", "dismiss_member"},
		},
		{
			principal: principalAgent,
			listed:    []string{"get_version", "get_task", "create_task", "update_step_status"},
			hidden:    []string{"update_settings", "dismiss_member", "upgrade_station"},
		},
		{
			principal: principalAdminAgent,
			listed:    []string{"get_version", "get_task", "create_task", "update_settings", "dismiss_member"},
		},
		{
			principal: principalOwner,
			listed:    []string{"get_version", "get_task", "create_task", "update_settings", "dismiss_member"},
		},
	} {
		t.Run(tc.principal.String(), func(t *testing.T) {
			visible := api.toolsVisibleTo(tc.principal, tools)

			names := map[string]bool{}
			order := []string{}
			for _, raw := range visible {
				name, _ := raw.(map[string]any)["name"].(string)
				names[name] = true
				order = append(order, name)
			}
			for _, want := range tc.listed {
				if !names[want] {
					t.Fatalf("%v cannot see %q, a tool its own class can call", tc.principal, want)
				}
			}
			for _, unwanted := range tc.hidden {
				if names[unwanted] {
					t.Fatalf("%v is shown %q, which it cannot call", tc.principal, unwanted)
				}
			}
			apiWantCatalogSubsequence(t, tools, order)
		})
	}

	t.Run("every listed tool is one the route table says this caller could call", func(t *testing.T) {
		for _, principal := range []principalClass{principalMachine, principalAgent, principalAdminAgent, principalOwner} {
			for _, raw := range api.toolsVisibleTo(principal, tools) {
				name, _ := raw.(map[string]any)["name"].(string)
				spec, known := api.mcpTools[name]
				if !known {
					t.Fatalf("%v is shown %q, which is on no route row at all", principal, name)
				}
				if spec.Requires != requiresPublic && !principalAtLeast(principal, spec.Requires) {
					t.Fatalf("%v is shown %q, whose row requires %v", principal, name, spec.Requires)
				}
			}
		}
	})

	t.Run("a tool whose route row declares a blank floor is dropped for everyone, the owner included", func(t *testing.T) {
		api.mcpTools["blank_floor_tool"] = RouteSpec{Method: http.MethodGet, Path: "/api/blank-floor"}
		t.Cleanup(func() { delete(api.mcpTools, "blank_floor_tool") })
		withBlank := append([]any{map[string]any{"name": "blank_floor_tool"}}, tools...)

		for _, principal := range []principalClass{principalMachine, principalAgent, principalAdminAgent, principalOwner} {
			names := map[string]bool{}
			for _, raw := range api.toolsVisibleTo(principal, withBlank) {
				name, _ := raw.(map[string]any)["name"].(string)
				names[name] = true
			}
			if names["blank_floor_tool"] || !names["get_version"] {
				t.Fatalf("%v: blank_floor_tool shown=%v, get_version shown=%v — want the blank-floor tool dropped and the rest kept",
					principal, names["blank_floor_tool"], names["get_version"])
			}
		}
	})

	t.Run("a descriptor no route row backs is dropped for everyone, the owner included", func(t *testing.T) {
		ghost := append([]any{map[string]any{"name": "retired_tool"}}, tools...)

		for _, principal := range []principalClass{principalMachine, principalAgent, principalAdminAgent, principalOwner} {
			names := map[string]bool{}
			for _, raw := range api.toolsVisibleTo(principal, ghost) {
				name, _ := raw.(map[string]any)["name"].(string)
				names[name] = true
			}
			if names["retired_tool"] || !names["get_version"] {
				t.Fatalf("%v: retired_tool shown=%v, get_version shown=%v — want the unbacked entry dropped and the rest kept",
					principal, names["retired_tool"], names["get_version"])
			}
		}
	})
}

func apiWantCatalogSubsequence(t *testing.T, catalog []any, names []string) {
	t.Helper()
	next := 0
	for _, raw := range catalog {
		if next == len(names) {
			return
		}
		if name, _ := raw.(map[string]any)["name"].(string); name == names[next] {
			next++
		}
	}
	if next != len(names) {
		t.Fatalf("the served order is not the catalog order — diverged at %q (%d of %d matched)",
			names[next], next, len(names))
	}
}

const mcpInstructionsWant = `Before your first call to any OffiCraft tool in a session, read that tool's input schema and build the arguments from it. In Claude Code the schema is not loaded until you ask for it: call ToolSearch with query "select:mcp__officraft__<tool name>".`

func TestHandleMcpApiMcpPost(t *testing.T) {
	t.Run("initialize echoes the protocol version the client asked for, names the station and tells the client to read tool schemas first", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner,
			`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"result": map[string]any{
				"protocolVersion": "2024-11-05",
				"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
				"serverInfo":      map[string]any{"name": "officraft", "version": appVersion},
				"instructions":    mcpInstructionsWant,
			},
		})
	})

	t.Run("initialize without a requested version answers the station's own protocol version", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":"a","method":"initialize"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      "a",
			"result": map[string]any{
				"protocolVersion": "2025-06-18",
				"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
				"serverInfo":      map[string]any{"name": "officraft", "version": appVersion},
				"instructions":    mcpInstructionsWant,
			},
		})
	})

	t.Run("ping answers an empty result under the same envelope", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":2,"method":"ping"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      2,
			"result":  map[string]any{},
		})
	})

	t.Run("a notification — no id, or the notifications/* namespace — is acknowledged 202 with no response object", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		for _, body := range []string{
			`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
			`{"jsonrpc":"2.0","method":"ping"}`,
			`{"jsonrpc":"2.0","id":3,"method":"notifications/cancelled"}`,
		} {
			rec := apiRequest(t, h, "POST", "/api/mcp", owner, body)
			if rec.Code != 202 {
				t.Fatalf("%s: want 202, got %d (%s)", body, rec.Code, rec.Body.String())
			}
			if got := rec.Body.String(); got != "null" {
				t.Fatalf("%s: want the bare null acknowledgement, got %q", body, got)
			}
		}
		dashboard.wantFrames()
	})

	t.Run("a body that is not JSON answers the parse error with a null id", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, "{{{")

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      nil,
			"error": map[string]any{
				"code":    -32700,
				"message": "parse error: body is not valid JSON",
			},
		})
	})

	t.Run("a JSON body that is not an object answers invalid request", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, `[{"jsonrpc":"2.0","id":1,"method":"ping"}]`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      nil,
			"error": map[string]any{
				"code":    -32600,
				"message": "invalid request: expected a JSON object",
			},
		})
	})

	t.Run("a method that is not a string answers invalid request with the id echoed back", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":7,"method":5}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      7,
			"error": map[string]any{
				"code":    -32600,
				"message": "invalid request: method must be a string",
			},
		})
	})

	t.Run("a method outside the transport's own vocabulary answers method not found", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":8,"method":"tools/invoke"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      8,
			"error": map[string]any{
				"code":    -32601,
				"message": "method not found: 'tools/invoke'",
			},
		})
	})

	t.Run("every non-owner principal class is served the tools its own class can call, and no others", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		api.loopback = h

		for _, tc := range []struct {
			class  principalClass
			id     string
			listed []string
			hidden []string
		}{
			{
				class: principalMachine, id: "m-t195-warden",
				listed: []string{"get_version", "get_task", "report_waking"},
				hidden: []string{"create_task", "update_settings"},
			},
			{
				class: principalAgent, id: "m-t195-agent",
				listed: []string{"get_version", "get_task", "create_task", "update_step_status"},
				hidden: []string{"update_settings", "dismiss_member"},
			},
			{
				class: principalAdminAgent, id: "m-t195-mira",
				listed: []string{"get_version", "create_task", "update_settings", "dismiss_member"},
			},
		} {
			t.Run(tc.class.String(), func(t *testing.T) {
				token := apiTestPrincipalToken(t, api, d, tc.class, tc.id)

				names := apiMCPListedNames(t, h, token)

				seen := map[string]bool{}
				for _, name := range names {
					seen[name] = true
				}
				for _, want := range tc.listed {
					if !seen[want] {
						t.Fatalf("%v is not shown %q, a tool it can call — a member plans against what it can see", tc.class, want)
					}
				}
				for _, unwanted := range tc.hidden {
					if seen[unwanted] {
						t.Fatalf("%v is shown %q, which its class is refused on call", tc.class, unwanted)
					}
				}
			})
		}
	})

	t.Run("a hidden tool is still refused on call rather than reported unknown", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		api.loopback = h
		token := apiTestPrincipalToken(t, api, d, principalAgent, "m-t195-caller")

		status, data := apiMCP(t, h, token,
			`{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"update_settings","arguments":{}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		result, _ := data["result"].(map[string]any)
		if result == nil || result["isError"] != true {
			t.Fatalf("an unlisted tool must still dispatch into its own route's refusal, got %v", data)
		}
		content, _ := result["content"].([]any)
		first, _ := content[0].(map[string]any)
		text, _ := first["text"].(string)
		if !strings.Contains(text, "principal not permitted") {
			t.Fatalf("want the route's own 403, got %q — hiding a tool is advertising, not a gate", text)
		}
	})

	t.Run("tools/list serves the frozen catalog and leaves the two transport rows out of it", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		wantTools, err := api.mcpCatalogTools()
		if err != nil {
			t.Fatalf("mcpCatalogTools: %v", err)
		}

		status, data := apiMCP(t, h, owner, `{"jsonrpc":"2.0","id":9,"method":"tools/list"}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		if data["jsonrpc"] != "2.0" || data["id"] != float64(9) {
			t.Fatalf("want the JSON-RPC envelope for id 9, got %v", data)
		}
		result, _ := data["result"].(map[string]any)
		if len(result) != 1 {
			t.Fatalf("tools/list result must carry tools and nothing else, got %v", result)
		}
		tools, _ := result["tools"].([]any)
		if len(tools) != len(wantTools) {
			t.Fatalf("want the frozen catalog's %d descriptors, got %d", len(wantTools), len(tools))
		}
		listed := map[string]any{}
		for _, raw := range tools {
			tool, _ := raw.(map[string]any)
			name, _ := tool["name"].(string)
			if name == "" {
				t.Fatalf("every descriptor must be named, got %v", tool)
			}
			listed[name] = tool
		}
		for _, absent := range []string{"get_events", "post_mcp"} {
			if _, found := listed[absent]; found {
				t.Fatalf("%q is the transport, not a tool — it must not be listed", absent)
			}
		}
		apiWantValue(t, "get_member", listed["get_member"], map[string]any{
			"name":        "get_member",
			"description": apiAnyString,
			"inputSchema": map[string]any{
				"type":       "object",
				"properties": map[string]any{"member_id": map[string]any{"type": "string"}},
				"required":   []any{"member_id"},
			},
		})
	})

	t.Run("tools/call params of the wrong shape answer invalid params without reaching a route", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		for _, probe := range []struct {
			body    string
			message string
		}{
			{`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":[]}`,
				"invalid params: expected an object"},
			{`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":1}}`,
				"invalid params: name must be a string"},
			{`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"get_member","arguments":[]}}`,
				"invalid params: 'arguments' must be an object"},
			{`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"get_events","arguments":{}}}`,
				"unknown tool: 'get_events'"},
		} {
			status, data := apiMCP(t, h, owner, probe.body)
			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", probe.body, status, data)
			}
			apiWantBody(t, data, map[string]any{
				"jsonrpc": "2.0",
				"id":      10,
				"error": map[string]any{
					"code":    -32602,
					"message": probe.message,
				},
			})
		}
		dashboard.wantFrames()
	})

	t.Run("a retired tool name is refused BY NAME, not as a name nobody recognises", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		if len(retiredMCPTools) != 10 {
			t.Fatalf("the retirement table holds %d names, want the ten this test enumerates: %v",
				len(retiredMCPTools), retiredMCPTools)
		}
		for _, probe := range []struct{ name, message string }{
			{"replace_lessons", "retired tool: 'replace_lessons' was removed together with the lessons " +
				"document, which no longer exists — record what you learned with 'write_lore_entry'"},
			{"patch_lessons", "retired tool: 'patch_lessons' was removed together with the lessons " +
				"document, which no longer exists — record what you learned with 'write_lore_entry'"},
			{"patch_task_learnings", "retired tool: 'patch_task_learnings' was removed together with the " +
				"task manual's learnings document, which no longer exists — record what you learned " +
				"with 'write_lore_entry'"},
			// T-197 folded the outsource-only middle layer away. These seven
			// are the merge-point half: the table and the removal landed from
			// different directions, so nothing on either side was ever red.
			{"list_outsource_workers", "retired tool: 'list_outsource_workers' was removed together with the " +
				"outsource-only worker surface, which no longer exists — outsource members are listed by the " +
				"same roster read as everyone else, so use 'get_members'"},
			{"refocus_outsource_worker", "retired tool: 'refocus_outsource_worker' was removed together with " +
				"the outsource-only worker surface, which no longer exists — refocus an outsource member " +
				"through the same door as staff, so use 'refocus_member'"},
			{"stop_outsource_worker", "retired tool: 'stop_outsource_worker' was removed together with the " +
				"outsource-only worker surface, which no longer exists — take an outsource member down " +
				"through the same door as staff, so use 'deactivate_member'"},
			{"restart_outsource_worker", "retired tool: 'restart_outsource_worker' was removed together with " +
				"the outsource-only worker surface, which no longer exists — bring an outsource member back " +
				"up through the same door as staff, so use 'activate_member'"},
			{"set_outsource_worker_model", "retired tool: 'set_outsource_worker_model' was removed together " +
				"with the outsource-only worker surface, which no longer exists — the model of an outsource " +
				"member is edited by the same write as the model of a staff member, so use 'update_member'"},
			{"accelerated_stop_outsource_worker", "retired tool: 'accelerated_stop_outsource_worker' was " +
				"removed together with the outsource-only worker surface, which no longer exists — the " +
				"accelerated stop is the same act on both sides now, so use 'accelerated_stop_member'"},
			{"force_stop_outsource_worker", "retired tool: 'force_stop_outsource_worker' was removed together " +
				"with the outsource-only worker surface, which no longer exists — the forced stop is the " +
				"same act on both sides now, so use 'force_stop_member'"},
		} {
			status, data := apiMCP(t, h, owner,
				`{"jsonrpc":"2.0","id":20,"method":"tools/call","params":{"name":"`+probe.name+`","arguments":{}}}`)
			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", probe.name, status, data)
			}
			// The code is unchanged (-32602, the same refusal class every
			// other parameter violation answers); only the sentence differs,
			// and the sentence is the deliverable: it must NOT be the one a
			// mistyped name gets.
			apiWantBody(t, data, map[string]any{
				"jsonrpc": "2.0",
				"id":      20,
				"error": map[string]any{
					"code":    -32602,
					"message": probe.message,
				},
			})
			errObj, _ := data["error"].(map[string]any)
			if got, _ := errObj["message"].(string); got == "unknown tool: '"+probe.name+"'" {
				t.Fatalf("%s is answered as an unrecognised name — the caller cannot tell retirement from a typo", probe.name)
			}
		}
		// A refusal that never reached a route also never published anything.
		dashboard.wantFrames()
	})

	t.Run("every other unknown name still answers exactly what it answered before", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		// The near-misses are the load-bearing rows: a retirement table that
		// matched loosely — case-folded, by prefix, by substring — would eat
		// these too and give back the retirement sentence for what really is
		// a typo, which is the very confusion this change exists to remove.
		for _, name := range []string{
			"zzz_no_such_tool_control",
			"REPLACE_LESSONS",
			"Patch_Lessons",
			"replace_lesson",
			"replace_lessons_v2",
			"write_lessons",
			// The same near-miss control for the T-197 family: the plural /
			// singular slip and the wrong-suffix slip are the two a caller
			// actually makes, and both must stay plain typos.
			"list_outsource_worker",
			"stop_outsource_workers",
			"Stop_Outsource_Worker",
			"set_outsource_worker_effort",
		} {
			status, data := apiMCP(t, h, owner,
				`{"jsonrpc":"2.0","id":21,"method":"tools/call","params":{"name":"`+name+`","arguments":{}}}`)
			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", name, status, data)
			}
			apiWantBody(t, data, map[string]any{
				"jsonrpc": "2.0",
				"id":      21,
				"error": map[string]any{
					"code":    -32602,
					"message": "unknown tool: '" + name + "'",
				},
			})
		}
		dashboard.wantFrames()
	})

	// 🔴 EVERY TOOL NAME A RETIREMENT MESSAGE SENDS THE CALLER TO MUST EXIST.
	// The whole value of these sentences is the onward path they name; a
	// refusal that points at a tool nobody serves is worse than the bare
	// "unknown tool" it replaced, because the reader now has a next move and it
	// is a dead end. Nothing else binds the message text to the live catalog:
	// an independent review planted the pair-mutant (rename the tool in the
	// table AND in the expectation, together) and every one of the 30 subtests
	// stayed green — same-source verification's one failure mode. So the check
	// reads the names OUT OF the messages and asks the real tool table, rather
	// than comparing one hand-typed string against another.
	t.Run("every tool a retirement message names is really served", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		api.loopback = h

		quoted := regexp.MustCompile(`'([a-z0-9_]+)'`)
		checked := 0
		for retiredName, message := range retiredMCPTools {
			for _, m := range quoted.FindAllStringSubmatch(message, -1) {
				named := m[1]
				// The message quotes its own retired name too; that one is
				// supposed to be gone.
				if named == retiredName {
					continue
				}
				if _, served := api.mcpTools[named]; !served {
					t.Errorf("the retirement message for %q sends the caller to %q, "+
						"which is not in the served tool table — a refusal that names a "+
						"dead end is worse than the bare unknown-tool answer it replaced",
						retiredName, named)
				}
				checked++
			}
		}
		// Zero onward names would make every assertion above vacuous, and the
		// regexp quietly matching nothing looks exactly like three clean passes.
		if checked != len(retiredMCPTools) {
			t.Fatalf("checked %d onward tool names across %d retirement messages, "+
				"want one per message — either a message stopped naming a way "+
				"forward, or the pattern stopped matching", checked, len(retiredMCPTools))
		}
	})

	t.Run("no caller class is served a retired name in tools/list", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.loopback = h

		if len(retiredMCPTools) != 10 {
			t.Fatalf("the retirement table holds %d names, want 10", len(retiredMCPTools))
		}
		for _, caller := range []struct {
			class      principalClass
			credential string
		}{
			{principalMachine, apiTestPrincipalToken(t, api, d, principalMachine, "m-t157-warden")},
			{principalAgent, apiTestPrincipalToken(t, api, d, principalAgent, "m-t157-agent")},
			{principalAdminAgent, apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-t157-mira")},
			{principalOwner, owner},
		} {
			t.Run(caller.class.String(), func(t *testing.T) {
				names := apiMCPListedNames(t, h, caller.credential)

				// Absence proves nothing against an empty list: pin that this
				// caller was served a real catalog first.
				if len(names) < 40 {
					t.Fatalf("%v is served only %d tools — too few for absence to mean anything", caller.class, len(names))
				}
				for _, name := range names {
					if _, retired := retiredMCPTools[name]; retired {
						t.Fatalf("%v is advertised %q, a retired tool — the refusal must not put it back on the surface",
							caller.class, name)
					}
				}
			})
		}
	})

	t.Run("a path argument that is missing, or one that could be cleaned into another route, is refused as a tool-level result", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		for _, probe := range []struct {
			arguments string
			message   string
		}{
			{`{}`, "field required: member_id"},
			{`{"member_id":"   "}`, "field required: member_id"},
			{`{"member_id":"../members"}`, "invalid path: member_id"},
		} {
			status, data := apiMCP(t, h, owner,
				`{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"get_member","arguments":`+probe.arguments+`}}`)
			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", probe.arguments, status, data)
			}
			message := probe.message + ". " + apiTestToolUsageHint("get_member")
			apiWantBody(t, data, map[string]any{
				"jsonrpc": "2.0",
				"id":      11,
				"result":  apiTestValidationToolResult(t, message),
			})
		}
		dashboard.wantFrames()
	})

	t.Run("a tools/call re-enters the route, writes through it and wraps the receipt as a CallToolResult", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiMCP(t, h, owner,
			`{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"update_member","arguments":{"member_id":"kip","name":"Kip Renamed"}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      12,
			"result": map[string]any{
				"content":           []any{map[string]any{"type": "text", "text": `{"id":"kip"}`}},
				"isError":           false,
				"structuredContent": map[string]any{"id": "kip"},
			},
		})
		_, member := apiJSON(t, h, "GET", "/api/members/kip", owner, "")
		apiWantValue(t, "member.name", member["name"], "Kip Renamed")
		dashboard.wantFrames(map[string]any{
			"seq":   1,
			"topic": "member",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "member",
				"key":     "owner::kip",
				"epoch":   1,
				"deleted": false,
				"payload": map[string]any{
					"id":            "kip",
					"name":          "Kip Renamed",
					"owner_id":      "owner",
					"status":        "active",
					"desired_state": "",
				},
			},
			"ts":      apiAnyNumber,
			"trigger": "owner",
		})
	})

	t.Run("a GET tool's leftover arguments become the query string the route binds", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)
		if status, data := apiJSON(t, h, "POST", "/api/tasks", owner,
			`{"title":"Ship it","executor_member_id":"kip"}`); status != 200 {
			t.Fatalf("create task: want 200, got %d (%v)", status, data)
		}

		status, data := apiMCP(t, h, owner,
			`{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"list_tasks","arguments":{"status":"done"}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      13,
			"result": map[string]any{
				"content": []any{map[string]any{"type": "text", "text": "[]"}},
				"isError": false,
			},
		})

		status, data = apiMCP(t, h, owner,
			`{"jsonrpc":"2.0","id":14,"method":"tools/call","params":{"name":"list_tasks","arguments":{"status":"nope"}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		message := "status must be one of not_started, in_progress, waiting_owner, " +
			"waiting_external, reassigning, done, terminated, duplicated. " + apiTestToolUsageHint("list_tasks")
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      14,
			"result":  apiTestValidationToolResult(t, message),
		})
	})

	t.Run("a tools/call whose arguments do not fit is refused naming the field, ends with where to read the tool's schema, and opens nothing", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")
		hint := apiTestToolUsageHint("create_reply_card")

		for _, probe := range []struct{ arguments, message string }{
			{`{"kind":"decision","summary":"s","options":[{"text":"a"}],"linked_task":"null"}`,
				`invalid request body: field "linked_task" received a string, but it must be an object or null. ` +
					`Send the JSON value itself, not a quoted string. ` + hint},
			{`{"kind":"decision","summary":"s","options":["a","b"],"linked_task":null}`,
				`invalid request body: field "options[0]" received a string, but it must be an object. ` +
					`Send the JSON value itself, not a quoted string. ` + hint},
			{`{"kind":"decision","summary":"s","options":[{"text":"a"}],"linked_task":null,"task":"T-1"}`,
				`invalid request body: unknown field "task". This tool does not accept it. ` + hint},
			{`{"kind":"decision","options":[{"text":"a"}],"linked_task":null}`,
				`field required: summary. ` + hint},
			{`{"kind":"poll","summary":"s","options":[{"text":"a"}],"linked_task":null}`,
				`kind must be 'decision' or 'action' or 'secret'. ` + hint},
		} {
			status, data := apiMCP(t, h, agent,
				`{"jsonrpc":"2.0","id":18,"method":"tools/call","params":{"name":"create_reply_card","arguments":`+probe.arguments+`}}`)

			if status != 200 {
				t.Fatalf("%s: want 200, got %d (%v)", probe.arguments, status, data)
			}
			apiWantBody(t, data, map[string]any{
				"jsonrpc": "2.0",
				"id":      18,
				"result":  apiTestValidationToolResult(t, probe.message),
			})
		}
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a route's own 4xx comes back as a successful JSON-RPC result carrying isError", func(t *testing.T) {
		_, h, owner := apiTestMCPServer(t)

		status, data := apiMCP(t, h, owner,
			`{"jsonrpc":"2.0","id":15,"method":"tools/call","params":{"name":"get_member","arguments":{"member_id":"ghost"}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      15,
			"result": map[string]any{
				"content": []any{map[string]any{"type": "text",
					"text": `{"error":{"code":"not_found","message":"member 'ghost' not found"}}`}},
				"isError": true,
				"structuredContent": map[string]any{
					"error": map[string]any{"code": "not_found", "message": "member 'ghost' not found"},
				},
			},
		})
	})

	t.Run("the caller's own rank travels with the loopback, so a plain agent's admin-gated tool is refused and nothing is written", func(t *testing.T) {
		api, h, owner := apiTestMCPServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiMCP(t, h, agent,
			`{"jsonrpc":"2.0","id":16,"method":"tools/call","params":{"name":"dismiss_member","arguments":{"member_id":"mira"}}}`)

		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"jsonrpc": "2.0",
			"id":      16,
			"result": map[string]any{
				"content": []any{map[string]any{"type": "text",
					"text": `{"error":{"code":"forbidden","message":"principal not permitted"}}`}},
				"isError": true,
				"structuredContent": map[string]any{
					"error": map[string]any{"code": "forbidden", "message": "principal not permitted"},
				},
			},
		})
		roster, member := apiJSON(t, h, "GET", "/api/members/mira", owner, "")
		if roster != 200 {
			t.Fatalf("mira must still be on the roster, got %d (%v)", roster, member)
		}
		apiWantValue(t, "member.roster_status", member["roster_status"], "active")
		dashboard.wantFrames()
	})

	t.Run("a request without a credential is refused 401 by the transport's own gate, not as a JSON-RPC error", func(t *testing.T) {
		_, h, _ := apiTestMCPServer(t)

		status, data := apiMCP(t, h, "", `{"jsonrpc":"2.0","id":17,"method":"ping"}`)

		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestHandoverNoticeTick(t *testing.T) {
	t.Run("a session below its notice point stays quiet and never runs the notice source", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":10}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		calls := 0

		frame, ok := api.handoverNoticeTick("kip", "claude", func() string {
			calls++
			return "close out and hand over"
		})

		if ok || frame != nil {
			t.Fatalf("want a quiet tick, got %q", frame)
		}
		if calls != 0 {
			t.Fatalf("the notice source ran %d times", calls)
		}
	})

	t.Run("past the notice point the tick reports the directed context-high frame once, and every later tick is quiet without composing anything", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		calls := 0
		notice := func() string {
			calls++
			return "close out and hand over"
		}

		frame, ok := api.handoverNoticeTick("kip", "claude", notice)

		if !ok {
			t.Fatalf("want a frame, got quiet")
		}
		if got := string(frame); got != `data: {"topic":"context-high","data":{"topic":"context-high","to":"kip",`+
			`"level":"warn","pct":45.0,"reason":"close out and hand over"}}`+"\n\n" {
			t.Fatalf("frame = %q", got)
		}
		anchor := infraTestMember(t, d, "kip").SessionBootTS
		if got := infraTestMember(t, d, "kip").HandoverNoticedTS; got != anchor {
			t.Fatalf("the claim must name this session's anchor %v, got %v", anchor, got)
		}
		if calls != 1 {
			t.Fatalf("the notice source ran %d times, want 1", calls)
		}

		again, ok := api.handoverNoticeTick("kip", "claude", notice)

		if ok || again != nil {
			t.Fatalf("the session's one notice is spent, got %q", again)
		}
		if calls != 1 {
			t.Fatalf("the notice source ran %d times after the claim, want 1", calls)
		}
	})

	t.Run("a new session after a real boundary is entitled to its own notice", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		notice := func() string { return "close out and hand over" }
		if _, ok := api.handoverNoticeTick("kip", "claude", notice); !ok {
			t.Fatalf("premise: the first session must be told")
		}

		api.clearSessionBootTS("kip")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}

		if _, ok := api.handoverNoticeTick("kip", "claude", notice); !ok {
			t.Fatalf("a fresh session must be told too")
		}
	})

	t.Run("a member already winding down is told nothing, and its notice is not spent on the silence", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/members/kip/force-stop", owner, ""); status != 200 {
			t.Fatalf("force-stop: want 200, got %d (%v)", status, data)
		}
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		calls := 0
		notice := func() string {
			calls++
			return "close out and hand over"
		}

		frame, ok := api.handoverNoticeTick("kip", "claude", notice)

		if ok || frame != nil {
			t.Fatalf("want silence, got %q", frame)
		}
		if calls != 0 {
			t.Fatalf("the notice source ran %d times", calls)
		}

		if status, data := apiJSON(t, h, "POST", "/api/members/kip/activate", owner, ""); status != 200 {
			t.Fatalf("activate: want 200, got %d (%v)", status, data)
		}
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}

		if _, ok := api.handoverNoticeTick("kip", "claude", notice); !ok {
			t.Fatalf("a cleared wind-down must leave the notice unspent")
		}
	})

	t.Run("a session with no anchor at all is quiet, because a notice off an unrecognisable anchor could never be claimed", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}
		calls := 0

		frame, ok := api.handoverNoticeTick("kip", "claude", func() string {
			calls++
			return "close out and hand over"
		})

		if ok || frame != nil {
			t.Fatalf("want silence, got %q", frame)
		}
		if calls != 0 {
			t.Fatalf("the notice source ran %d times", calls)
		}
	})

	t.Run("a notice source with nothing to say leaves the session's one notice unspent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "kip", "")
		api.onFirstConnect("kip")
		if status, data := apiJSON(t, h, "POST", "/api/agent/context", agent, `{"context_pct":45}`); status != 200 {
			t.Fatalf("context ingest: want 200, got %d (%v)", status, data)
		}

		frame, ok := api.handoverNoticeTick("kip", "claude", func() string { return "" })

		if ok || frame != nil {
			t.Fatalf("want silence, got %q", frame)
		}
		if _, ok := api.handoverNoticeTick("kip", "claude", func() string { return "close out and hand over" }); !ok {
			t.Fatalf("the notice must still be available")
		}
	})
}

const infraClobberReason = `session_already_exists: tmux session "member-kip" is already live (clobber-guard refused to stomp it)`

// infraSeededGauge is the gauge entry infraSeedAnchoredSession leaves behind.
func infraSeededGauge() map[string]any {
	return map[string]any{
		"auto_compact_window": 400000,
		"boot_ts":             1700000000.0,
		"compaction_count":    3,
		"context_pct":         45.0,
		"context_pct_ts":      1700000100.0,
		"rate_limits":         map[string]any{},
		"ts":                  1700000100.0,
	}
}

// infraSeedAnchoredSession gives id a running session anchored at 1700000000
// whose one handover notice has already gone out.
func infraSeedAnchoredSession(t *testing.T, api *apiServer, d *DAL, id string) {
	t.Helper()
	if err := d.SetMemberSessionBootTS(id, 1700000000); err != nil {
		t.Fatalf("SetMemberSessionBootTS: %v", err)
	}
	if err := d.SetMemberHandoverNoticedTS(id, 1700000000); err != nil {
		t.Fatalf("SetMemberHandoverNoticedTS: %v", err)
	}
	api.rememberHandoverClaim(id, 1700000000)
	api.gauge.Set(id, infraSeededGauge())
}

// infraWantSession asserts an actor's whole session state: both durable
// columns, the notice-claim cache and the gauge entry (nil = no entry).
func infraWantSession(t *testing.T, api *apiServer, d *DAL, id string, bootTS, claim float64, gauge map[string]any) {
	t.Helper()
	m := infraTestMember(t, d, id)
	if m.SessionBootTS != bootTS {
		t.Fatalf("durable anchor: want %v, got %v", bootTS, m.SessionBootTS)
	}
	if m.HandoverNoticedTS != claim {
		t.Fatalf("durable notice claim: want %v, got %v", claim, m.HandoverNoticedTS)
	}
	if got := api.cachedHandoverClaim(id); got != claim {
		t.Fatalf("cached notice claim: want %v, got %v", claim, got)
	}
	apiTestWantEqual(t, "gauge entry", api.gauge.Get(id), gauge)
}

func infraTestReportCost(t *testing.T, h http.Handler, token string, cost float64) {
	t.Helper()
	body := fmt.Sprintf(`{"cost":%v}`, cost)
	if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", token, body); status != 200 {
		t.Fatalf("telemetry %s: want 200, got %d (%v)", body, status, data)
	}
}

func infraTestReportAccountCost(t *testing.T, h http.Handler, token string, cost float64) {
	t.Helper()
	body := fmt.Sprintf(`{"cost":%v,"account":"acct/x","runtime":"claude"}`, cost)
	if status, data := apiJSON(t, h, "POST", "/api/monitoring/telemetry", token, body); status != 200 {
		t.Fatalf("telemetry %s: want 200, got %d (%v)", body, status, data)
	}
}

// infraTestCostSum is the total the cockpit shows: live cost plus banked_cost.
func infraTestCostSum(t *testing.T, h http.Handler, owner, id string) float64 {
	t.Helper()
	row := apiTestSession(t, h, owner, id)
	live, _ := row["cost"].(float64)
	banked, _ := row["banked_cost"].(float64)
	return live + banked
}

func infraTestReportWaking(t *testing.T, h http.Handler, token string) {
	t.Helper()
	if status, data := apiJSON(t, h, "POST", "/api/self/waking", token, ""); status != 200 {
		t.Fatalf("report waking: want 200, got %d (%v)", status, data)
	}
}

// infraTestPreviousSessionToken is a credential issued before any apiTestAgentToken
// minted later in the test: a session that a later waking report replaces.
func infraTestPreviousSessionToken(t *testing.T, api *apiServer, id string) string {
	t.Helper()
	tok, err := mintJWT(id, "agent", 3600, api.keys.signingSecret(), time.Now().Unix()-300, "")
	if err != nil {
		t.Fatalf("mintJWT: %v", err)
	}
	return tok
}

// infraTestMember reads one roster row back, for the durable half of an edge
// whose other half is in memory.
func infraTestMember(t *testing.T, d *DAL, id string) Member {
	t.Helper()
	m, err := d.GetMember(id)
	if err != nil {
		t.Fatalf("GetMember(%q): %v", id, err)
	}
	if m == nil {
		t.Fatalf("GetMember(%q): no row", id)
	}
	return *m
}

// infraWantGaugeKeys asserts an actor's in-memory gauge entry carries exactly
// these keys — the surface a session boundary adds to and takes from.
func infraWantGaugeKeys(t *testing.T, api *apiServer, id string, want ...string) {
	t.Helper()
	got := []string{}
	for key := range api.gauge.Get(id) {
		got = append(got, key)
	}
	sort.Strings(got)
	sort.Strings(want)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("gauge %q keys: want %v, got %v", id, want, got)
	}
}

// apiEventStream is one live GET /api/events connection driven through the
// whole handler stack in memory. The route only returns when its request
// context ends, so every stream is opened under a cancel + hard deadline and
// the cleanup WAITS for the handler to return: a test that forgets to stop one
// still terminates, and nothing leaks past the test that opened it.
type apiEventStream struct {
	t      *testing.T
	mu     sync.Mutex
	header http.Header
	status int
	body   strings.Builder
	wrote  chan struct{}
	done   chan struct{}
	cancel context.CancelFunc
}

func (c *apiEventStream) Header() http.Header { return c.header }

func (c *apiEventStream) WriteHeader(status int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.status == 0 {
		c.status = status
	}
}

func (c *apiEventStream) Write(p []byte) (int, error) {
	c.mu.Lock()
	if c.status == 0 {
		c.status = http.StatusOK
	}
	c.body.Write(p)
	c.mu.Unlock()
	select {
	case c.wrote <- struct{}{}:
	default:
	}
	return len(p), nil
}

func (c *apiEventStream) Flush() {}

func (c *apiEventStream) text() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.body.String()
}

func (c *apiEventStream) code() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.status
}

// apiEventsStream opens GET /api/events with credential and body, and answers
// once the handler has written its greeting.
func apiEventsStream(t *testing.T, h http.Handler, credential, body string) *apiEventStream {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	req := httptest.NewRequest("GET", "/api/events", strings.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	if credential != "" {
		req.Header.Set("Authorization", "Bearer "+credential)
	}
	c := &apiEventStream{
		t: t, header: http.Header{},
		wrote:  make(chan struct{}, 64),
		done:   make(chan struct{}),
		cancel: cancel,
	}
	go func() {
		defer close(c.done)
		h.ServeHTTP(c, req)
	}()
	t.Cleanup(func() { cancel(); <-c.done })
	c.waitFor(": connected\n\n")
	return c
}

// waitFor blocks until the stream text contains want, and fails rather than
// hanging if the stream ends or the wait runs long.
func (c *apiEventStream) waitFor(want string) {
	c.t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		if strings.Contains(c.text(), want) {
			return
		}
		select {
		case <-c.wrote:
		case <-c.done:
			if strings.Contains(c.text(), want) {
				return
			}
			c.t.Fatalf("the stream ended without %q: %q", want, c.text())
		case <-deadline:
			c.t.Fatalf("timed out waiting for %q on the stream: %q", want, c.text())
		case <-time.After(10 * time.Millisecond):
		}
	}
}

// stop ends the connection the way a client dropping does, and waits for the
// handler — including its last-disconnect edge — to finish.
func (c *apiEventStream) stop() {
	c.cancel()
	<-c.done
}

// wantWireFrames asserts the delta frames written onto THIS socket, decoded the
// way apiTestListener.wantFrames decodes the buffered ones.
func (c *apiEventStream) wantWireFrames(want ...map[string]any) {
	c.t.Helper()
	got := []any{}
	for _, chunk := range strings.Split(c.text(), "\n\n") {
		if !strings.Contains(chunk, "\ndata: ") {
			continue
		}
		got = append(got, apiDecodeSSEFrame(c.t, []byte(chunk+"\n\n")))
	}
	expected := make([]any, len(want))
	for i := range want {
		expected[i] = want[i]
	}
	apiWantValue(c.t, "wire", any(got), any(expected))
}

// apiTestMonitoringRow reads one actor's cockpit row back from GET
// /api/monitoring — the surface the cost figures and the SSE presence
// projection are actually read on.
func apiTestMonitoringRow(t *testing.T, h http.Handler, owner, collection, key, id string) map[string]any {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/monitoring", owner, "")
	if status != 200 {
		t.Fatalf("GET /api/monitoring: want 200, got %d (%v)", status, data)
	}
	rows, _ := data[collection].([]any)
	for _, raw := range rows {
		row, _ := raw.(map[string]any)
		if row[key] == id {
			return row
		}
	}
	return nil
}

func apiTestSession(t *testing.T, h http.Handler, owner, id string) map[string]any {
	t.Helper()
	return apiTestMonitoringRow(t, h, owner, "sessions", "id", id)
}

func apiTestAccount(t *testing.T, h http.Handler, owner, account string) map[string]any {
	t.Helper()
	return apiTestMonitoringRow(t, h, owner, "accounts", "account", account)
}

// apiTestMCPServer is newAPITestServer with the tools/call loopback wired the
// way serve time wires it (server.go). Without this every tools/call answers
// "loopback handler not wired" instead of re-entering the route.
func apiTestMCPServer(t *testing.T) (*apiServer, http.Handler, string) {
	t.Helper()
	api, h, _, owner := newAPITestServer(t)
	api.loopback = h
	return api, h, owner
}

func apiTestToolUsageHint(tool string) string {
	return `To see how to call this tool, read its input schema before retrying: in Claude Code, ` +
		`call ToolSearch with query "select:mcp__officraft__` + tool + `"; in other runtimes, ` +
		`read the "` + tool + `" entry returned by MCP tools/list.`
}

func apiTestValidationToolResult(t *testing.T, message string) map[string]any {
	t.Helper()
	refusal := map[string]any{"error": map[string]any{"code": "validation_error", "message": message}}
	text, err := json.Marshal(refusal)
	if err != nil {
		t.Fatalf("marshal refusal: %v", err)
	}
	return map[string]any{
		"content":           []any{map[string]any{"type": "text", "text": string(text)}},
		"isError":           true,
		"structuredContent": refusal,
	}
}

// apiMCP posts one JSON-RPC envelope at POST /api/mcp and answers the decoded
// response with its status.
func apiMCP(t *testing.T, h http.Handler, credential, body string) (int, map[string]any) {
	t.Helper()
	return apiJSON(t, h, "POST", "/api/mcp", credential, body)
}

// A session boundary clears the durable anchor and the durable notice claim
// together: when the claim cannot be cleared, the anchor is not cleared either,
// and a retry clears both.
func TestASessionBoundaryClearsTheAnchorAndTheNoticeClaimTogether(t *testing.T) {
	api, _, d, _ := newAPITestServer(t)
	infraSeedAnchoredSession(t, api, d, "kip")
	windowRefuse(t, d, "refuse_claim_clear", `BEFORE UPDATE OF handover_noticed_ts ON member WHEN NEW.handover_noticed_ts = 0`,
		"the claim clear fails")

	api.clearSessionBootTS("kip")

	if m := infraTestMember(t, d, "kip"); m.SessionBootTS != 1700000000 || m.HandoverNoticedTS != 1700000000 {
		t.Fatalf("after a failed clear: anchor %v, claim %v; want both still 1700000000",
			m.SessionBootTS, m.HandoverNoticedTS)
	}

	if _, err := d.wdb.Exec(`DROP TRIGGER refuse_claim_clear`); err != nil {
		t.Fatalf("drop trigger: %v", err)
	}
	api.clearSessionBootTS("kip")

	if m := infraTestMember(t, d, "kip"); m.SessionBootTS != 0 || m.HandoverNoticedTS != 0 {
		t.Fatalf("after the retry: anchor %v, claim %v; want both 0", m.SessionBootTS, m.HandoverNoticedTS)
	}
}
