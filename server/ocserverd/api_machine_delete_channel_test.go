package main

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"testing"
)

func TestDeletingAMachineRevokesItsChannelKey(t *testing.T) {
	t.Run("the deleted machine's key is revoked in the same delete: the key list says so and the key no longer opens the channel, sign-in included, under enforce mode", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		tokBox := putTestWarden(t, js.api, "m-box")
		putTestWarden(t, js.api, "m-keep")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		keepKey := registerTestMachineKey(t, js.api, "m-keep", testP256Key(t, 0x37))
		box, _ := channelTestClient(t, js.srv.URL, channelTLSConfig(t, testP256Key(t, 0x35), js.api.channelID.spki))
		keep := channelClient(t, js.srv.URL, testP256Key(t, 0x37), js.api.channelID.spki)
		if code, body := channelCall(t, box, "GET", "/api/machines/credential-policy", tokBox, ""); code != http.StatusOK {
			t.Fatalf("m-box through the channel before the delete: want 200, got %d %s", code, body)
		}
		fresh := js.turnOnThroughChannel(t, owner)
		// What the key is worth while it is live: under enforce mode it is a
		// joined device, so the password alone signs in through it.
		if code, body := channelCall(t, box, "POST", "/api/login", "", `{"password":"`+enforceTestPassword+`"}`); code != http.StatusOK {
			t.Fatalf("sign-in through m-box's key before the delete: want 200, got %d %s", code, body)
		}

		code, body := channelCall(t, js.browser, "DELETE", "/api/machines/m-box", fresh, "")
		if want := `{"member_id":"m-box","machine_id":"m-box","removed":true}`; code != http.StatusOK || strings.TrimSpace(body) != want {
			t.Fatalf("DELETE /api/machines/m-box: want 200 %s, got %d %s", want, code, body)
		}

		code, body = channelCall(t, js.browser, "GET", "/api/channel/status", fresh, "")
		want := `{"enforce":true,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint35 + `","key_id":"` + boxKey.ID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-box","status":"revoked"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint37 + `","key_id":"` + keepKey.ID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-keep","status":"active"}` +
			`],"machines":[{"machine_id":"m-keep","state":"joined"},{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("channel status after the delete: want 200 %s, got %d %s", want, code, body)
		}

		resp, body, err := channelDo(t, box, "GET", "/api/auth/status", "")
		if err != nil {
			t.Fatal(err)
		}
		refused := `{"error":{"code":"forbidden","message":"channel client key refused: client key ` + boxKey.ID + ` is revoked"}}`
		if resp.StatusCode != http.StatusForbidden || strings.TrimSpace(body) != refused || !resp.Close {
			t.Errorf("m-box's key on its open connection: want 403 %s closing the connection, got %d %s close=%v", refused, resp.StatusCode, body, resp.Close)
		}
		if resp, body, err := channelDo(t, box, "POST", "/api/login", ""); err == nil || err.Error() != `Post "https://station/api/login": remote error: tls: bad certificate` {
			t.Errorf("m-box's key at a new handshake: want the bad-certificate alert, got %v %v %s", resp, err, body)
		}
		if code, body := channelCall(t, keep, "GET", "/api/auth/status", "", ""); code != http.StatusOK {
			t.Errorf("m-keep's key after m-box was deleted: want 200, got %d %s", code, body)
		}
	})

	t.Run("a refused delete leaves the machine's key active", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		selfKey := registerTestMachineKey(t, js.api, ServerSelfHost, testP256Key(t, 0x37))
		putTestMember(t, js.api, testAgent("a-delete-blocker"))
		l, err := js.api.hub.Connect("a-delete-blocker", "m-box")
		if err != nil {
			t.Fatal(err)
		}
		defer js.api.hub.Disconnect(l)

		for _, c := range []struct{ id, msg string }{
			{"m-box", "machine still has agent(s) running; move or stop them first"},
			{ServerSelfHost, "the server-local machine cannot be deleted"},
		} {
			if code, body := js.call(t, "DELETE", "/api/machines/"+c.id, owner); code != http.StatusConflict || strings.TrimSpace(body) != conflictBody(c.msg) {
				t.Errorf("DELETE %s: want 409 %s, got %d %s", c.id, conflictBody(c.msg), code, body)
			}
		}
		code, body := js.call(t, "GET", "/api/channel/status", owner)
		want := `{"enforce":false,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint35 + `","key_id":"` + boxKey.ID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-box","status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint37 + `","key_id":"` + selfKey.ID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-server-self","status":"active"}` +
			`],"machines":[{"machine_id":"m-box","state":"joined"},{"machine_id":"m-server-self","state":"joined"}],"legacy_member_ids":[]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("channel status after the refused deletes: want 200 %s, got %d %s", want, code, body)
		}
		box := channelClient(t, js.srv.URL, testP256Key(t, 0x35), js.api.channelID.spki)
		if code, body := channelCall(t, box, "GET", "/api/auth/status", "", ""); code != http.StatusOK {
			t.Errorf("m-box's key after the refused delete: want 200, got %d %s", code, body)
		}
	})

	t.Run("the same box added again after the delete is a new machine whose new install command joins it, unmarked", func(t *testing.T) {
		js := newJoinedStation(t)
		owner := js.signInDirect(t)
		putTestWarden(t, js.api, "m-box")
		boxKey := registerTestMachineKey(t, js.api, "m-box", testP256Key(t, 0x35))
		fresh := js.turnOnThroughChannel(t, owner)
		if code, body := channelCall(t, js.browser, "DELETE", "/api/machines/m-box", fresh, ""); code != http.StatusOK {
			t.Fatalf("DELETE /api/machines/m-box: want 200, got %d %s", code, body)
		}

		// The console's Add machine, then that row's Install.
		code, body := channelCall(t, js.browser, "POST", "/api/machines", fresh, `{"display_name":"box again"}`)
		if code != http.StatusOK {
			t.Fatalf("add the box again: want 200, got %d %s", code, body)
		}
		var added machineOnboardResultDTO
		if err := json.Unmarshal([]byte(body), &added); err != nil {
			t.Fatal(err)
		}
		if !regexp.MustCompile(`^m-[0-9a-f]{12}$`).MatchString(added.MachineID) {
			t.Fatalf("the box added again got machine id %q, want a new m-<12 hex>", added.MachineID)
		}
		code, body = channelCall(t, js.browser, "POST", "/api/machines/install-command", fresh, `{"machine_id":"m-box"}`)
		if want := `{"error":{"code":"not_found","message":"machine 'm-box' not found"}}`; code != http.StatusNotFound || strings.TrimSpace(body) != want {
			t.Errorf("install command for the deleted id: want 404 %s, got %d %s", want, code, body)
		}
		res := mintInstallCommand(t, js.enforceStack, js.browser, `{"machine_id":"`+added.MachineID+`"}`)
		code, body = joinWith(t, js.enforceStack, testP256Key(t, 0x31), res.JoinCode)
		if code != http.StatusOK {
			t.Fatalf("join with the new install command: want 200, got %d %s", code, body)
		}
		var joined machineClaimResultDTO
		if err := json.Unmarshal([]byte(body), &joined); err != nil {
			t.Fatal(err)
		}
		newKey, err := js.api.dal.LiveMachineChannelKey(added.MachineID)
		if err != nil || newKey == nil {
			t.Fatalf("the new machine's key: %+v %v", newKey, err)
		}

		code, body = channelCall(t, js.browser, "GET", "/api/channel/status", fresh, "")
		want := `{"enforce":true,"server_fingerprint":"` + testServerFingerprint + `","keys":[` +
			`{"created_ts":0,"fingerprint":"` + testBrowserFingerprint21 + `","key_id":"` + js.browserKeyID + `","kind":"browser","label":"browser","last_seen_ts":null,"machine_id":null,"status":"active"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint35 + `","key_id":"` + boxKey.ID + `","kind":"machine","label":"","last_seen_ts":null,"machine_id":"m-box","status":"revoked"},` +
			`{"created_ts":0,"fingerprint":"` + testMachineFingerprint31 + `","key_id":"` + newKey.ID + `","kind":"machine","label":"new-box","last_seen_ts":null,"machine_id":"` + added.MachineID + `","status":"active"}` +
			`],"machines":[{"machine_id":"` + added.MachineID + `","state":"joined"},{"machine_id":"m-server-self","state":"not_joined"}],"legacy_member_ids":[]}`
		if code != http.StatusOK || statusWithoutTimes(t, body) != want {
			t.Errorf("channel status after the box rejoined: want 200 %s, got %d %s", want, code, body)
		}
		again := channelClient(t, js.srv.URL, testP256Key(t, 0x31), js.api.channelID.spki)
		if code, body := channelCall(t, again, "GET", "/api/machines/credential-policy", joined.Token, ""); code != http.StatusOK {
			t.Errorf("the rejoined box through the channel: want 200, got %d %s", code, body)
		}
	})
}
