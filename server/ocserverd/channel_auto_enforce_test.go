package main

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newFreshStation is a station as this version's first boot leaves it: the
// seeded roster, the claim token the boot mints, the channel up, no password.
// OC_NO_ONBOARDING=1 keeps the activation from installing a warden on the
// machine running the test; it is also how a trial station runs.
func newFreshStation(t *testing.T) (joinedStation, string) {
	t.Helper()
	t.Setenv("OC_NO_ONBOARDING", "1")
	st := newEnforceStack(t)
	st.api.channelID = testChannelIdentityIn(t, filepath.Dir(st.dbPath))
	st.api.channel = newChannelGateway(st.api)
	st.api.channel.start(context.Background())
	t.Cleanup(st.api.channel.close)
	j, err := loadOrCreateChannelJoin(channelOpaqueKeyPathFor(st.dbPath))
	if err != nil {
		t.Fatal(err)
	}
	st.api.channelJoin = j
	st.api.channelEnforce.recheck = 0
	st.api.credentialFailureFloor = time.Millisecond
	claim, err := ensureFirstRunClaimToken(st.dal, false, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	return joinedStation{enforceStack: st}, claim
}

// activate is the first-run page setting the Owner's password.
func activate(t *testing.T, js joinedStation, claim string) string {
	t.Helper()
	code, body := revokeCall(t, "POST", js.srv.URL+"/api/auth/activate", "",
		`{"claim_token":"`+claim+`","password":"`+enforceTestPassword+`","display_language":"en"}`)
	return tokenFromLogin(t, code, body)
}

// registerBrowser is POST /api/channel/browser-key for the Ed25519 key built
// from seed, direct or through c when c is not nil.
func registerBrowser(t *testing.T, js joinedStation, c *http.Client, token string, seed byte) (int, string, channelBrowserKeyResultDTO) {
	t.Helper()
	body := `{"public_key":"` + encodeTestPublicKey(t, testEd25519Key(seed).Public()) + `"}`
	var code int
	var raw string
	if c == nil {
		code, raw = revokeCall(t, "POST", js.srv.URL+browserKeyPath, token, body)
	} else {
		code, raw = channelCall(t, c, "POST", browserKeyPath, token, body)
	}
	var res channelBrowserKeyResultDTO
	_ = json.Unmarshal([]byte(raw), &res)
	return code, raw, res
}

func browserKeyBody(keyID string) string {
	return `{"key_id":"` + keyID + `","server_fingerprint":"` + testServerFingerprint +
		`","server_public_key":"` + testChannelServerPublicKey + `","status":"active"}`
}

// joinThenPresent is the console's way in on a new station: the browser
// registers its key directly, which turns nothing on and hands out no token,
// then presents it again through the channel it now opens.
func joinThenPresent(t *testing.T, js joinedStation, token string, seed byte) (int, string, channelBrowserKeyResultDTO, *http.Client) {
	t.Helper()
	code, body, res := registerBrowser(t, js, nil, token, seed)
	if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
		t.Fatalf("the direct registration: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
	}
	c := js.channelClientFor(t, seed)
	code, body, res = registerBrowser(t, js, c, token, seed)
	return code, body, res, c
}

func browserKeyTurnedOnBody(keyID, token string) string {
	return `{"key_id":"` + keyID + `","server_fingerprint":"` + testServerFingerprint +
		`","server_public_key":"` + testChannelServerPublicKey + `","status":"active","enforce":true,"token":"` + token + `","expires_in":3600}`
}

func TestANewStationTurnsEnforceModeOnWithItsFirstBrowser(t *testing.T) {
	t.Run("the first browser's direct registration turns nothing on; its key presented through the channel does, and it stays signed in through the channel; direct requests are refused", func(t *testing.T) {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Fatalf("host status before the first browser: got %q", out)
		}

		code, body, res := registerBrowser(t, js, nil, first, 0x21)
		if code != http.StatusOK || !keyIDPattern.MatchString(res.KeyID) || body != browserKeyBody(res.KeyID) {
			t.Fatalf("first browser, direct: want 200 %s without a token, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Fatalf("host status after the direct registration: got %q", out)
		}
		if code, body := js.call(t, "GET", loginProtectionPath, first); code != http.StatusOK {
			t.Fatalf("a direct request after the direct registration: want 200, got %d %s", code, body)
		}

		browser := js.channelClientFor(t, 0x21)
		code, body, res = registerBrowser(t, js, browser, first, 0x21)
		if want := browserKeyTurnedOnBody(res.KeyID, res.Token); code != http.StatusOK || res.Token == "" || body != want {
			t.Fatalf("the same key through the channel: want 200 %s, got %d %s", want, code, body)
		}
		if code, body := channelCall(t, browser, "GET", loginProtectionPath, res.Token, ""); code != http.StatusOK || body != `{"mfa_enrolled":false,"passkey_count":0}` {
			t.Errorf("the same browser's next request, through the channel with the token it was handed: want 200, got %d %s", code, body)
		}
		if code, body := js.call(t, "GET", loginProtectionPath, res.Token); code != http.StatusForbidden || body != channelRequiredBody {
			t.Errorf("a direct request: want 403 %s, got %d %s", channelRequiredBody, code, body)
		}
		if code, body := channelCall(t, browser, "GET", loginProtectionPath, first, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("the token from the activation, through the channel: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}

		// Another browser later joins through the channel; nothing turns on again.
		code, body, second := registerBrowser(t, js, browser, res.Token, 0x22)
		if code != http.StatusOK || body != browserKeyBody(second.KeyID) {
			t.Errorf("a second browser: want 200 %s, got %d %s", browserKeyBody(second.KeyID), code, body)
		}
		if code, body := channelCall(t, browser, "GET", loginProtectionPath, res.Token, ""); code != http.StatusOK {
			t.Errorf("the first browser's token after the second joined: want 200, got %d %s", code, body)
		}

		// Setting the password already prepared the password join: no sign-in since.
		_, spki := newJoinBrowserKey(t)
		if r := browserJoin(t, js.srv.URL, enforceTestPassword, "", spki, relay{}); r.stage != "ok" {
			t.Errorf("a new browser joining with the password: stopped at %s: %d %s", r.stage, r.status, r.body)
		}
	})

	t.Run("unusable password-join key material does not hold it back", func(t *testing.T) {
		js, claim := newFreshStation(t)
		js.api.channelJoin = nil
		code, body, res, _ := joinThenPresent(t, js, activate(t, js, claim), 0x21)
		if want := browserKeyTurnedOnBody(res.KeyID, res.Token); code != http.StatusOK || res.Token == "" || body != want {
			t.Fatalf("the first browser through the channel: want 200 %s, got %d %s", want, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("a key registered through another browser's channel turns nothing on; through its own it does", func(t *testing.T) {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		for _, seed := range []byte{0x21, 0x22} {
			if code, body, res := registerBrowser(t, js, nil, first, seed); code != http.StatusOK || body != browserKeyBody(res.KeyID) {
				t.Fatalf("direct registration of %#x: want 200 without a token, got %d %s", seed, code, body)
			}
		}
		code, body, res := registerBrowser(t, js, js.channelClientFor(t, 0x21), first, 0x22)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("the second key through the first browser's channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Fatalf("host status: got %q", out)
		}
		code, body, res = registerBrowser(t, js, js.channelClientFor(t, 0x22), first, 0x22)
		if want := browserKeyTurnedOnBody(res.KeyID, res.Token); code != http.StatusOK || body != want {
			t.Errorf("the second key through its own channel: want 200 %s, got %d %s", want, code, body)
		}
	})

	t.Run("the server host's warden and the assistant on it get fresh credentials through the channel", func(t *testing.T) {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		selfKey := testP256Key(t, 0x34)
		registerTestMachineKey(t, js.api, ServerSelfHost, selfKey)
		wardenTok, err := js.api.mintWardenToken(Member{ID: ServerSelfHost, Kind: KindWarden})
		if err != nil {
			t.Fatal(err)
		}
		host := machineStreamClient(t, js.srv.URL, selfKey, js.api.channelID.spki)
		openEventStream(t, host, "https://station/api/events", wardenTok)
		awaitOnline(t, js.api, ServerSelfHost)
		mira, err := js.dal.GetMember(seedMiraID)
		if err != nil || mira == nil {
			t.Fatalf("seeded assistant: %+v %v", mira, err)
		}
		mira.DesiredState = DesiredStateOnline
		putTestMember(t, js.api, *mira)

		if code, body, res, _ := joinThenPresent(t, js, first, 0x21); code != http.StatusOK || res.Token == "" {
			t.Fatalf("first browser through the channel: want 200 with a token, got %d %s", code, body)
		}
		if code, body := channelCall(t, host, "GET", "/api/machines/credential-policy", wardenTok, ""); code != http.StatusUnauthorized || body != invalidTokenBody {
			t.Errorf("the warden's old credential: want 401 %s, got %d %s", invalidTokenBody, code, body)
		}
		code, body := channelCall(t, host, "POST", "/api/channel/machine-credential", "", "")
		var fresh machineClaimResultDTO
		if code != http.StatusOK || json.Unmarshal([]byte(body), &fresh) != nil || fresh.MachineID != ServerSelfHost {
			t.Fatalf("the warden asks for a fresh credential through the channel: want 200, got %d %s", code, body)
		}
		if code, body := channelCall(t, host, "GET", "/api/machines/credential-policy", fresh.Token, ""); code != http.StatusOK {
			t.Errorf("the warden's fresh credential: want 200, got %d %s", code, body)
		}
		code, body = channelCall(t, host, "POST", "/api/channel/member-credential", "", `{"member_id":"`+seedMiraID+`"}`)
		var miraCred channelMemberCredentialResultDTO
		if code != http.StatusOK || json.Unmarshal([]byte(body), &miraCred) != nil || miraCred.MemberID != seedMiraID {
			t.Fatalf("the assistant's credential through the server host's channel: want 200, got %d %s", code, body)
		}
		if code, body := channelCall(t, host, "GET", "/api/members/"+seedMiraID, miraCred.Token, ""); code != http.StatusOK {
			t.Errorf("the assistant's fresh credential: want 200, got %d %s", code, body)
		}
	})

	t.Run("while a member is still on a direct connection the first browser does not turn it on; a browser joining after it moved does", func(t *testing.T) {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		mira, err := js.dal.GetMember(seedMiraID)
		if err != nil || mira == nil {
			t.Fatalf("seeded assistant: %+v %v", mira, err)
		}
		mira.DesiredState = DesiredStateOnline
		putTestMember(t, js.api, *mira)
		miraTok, err := js.api.mintAgentToken(seedMiraID, "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		_, hangUp := openCancelableStream(t, http.DefaultClient, js.srv.URL+"/api/events", miraTok)
		awaitOnline(t, js.api, seedMiraID)

		code, body, res, _ := joinThenPresent(t, js, first, 0x21)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("first browser through the channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Fatalf("host status after the first browser: got %q", out)
		}

		hangUp()
		awaitOffline(t, js.api, seedMiraID)
		code, body, second, _ := joinThenPresent(t, js, first, 0x22)
		if want := browserKeyTurnedOnBody(second.KeyID, second.Token); code != http.StatusOK || second.Token == "" || body != want {
			t.Fatalf("a browser joining after the move: want 200 %s, got %d %s", want, code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOn {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("while it waits the status says so, and the same browser presenting its key again turns it on", func(t *testing.T) {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		mira, err := js.dal.GetMember(seedMiraID)
		if err != nil || mira == nil {
			t.Fatalf("seeded assistant: %+v %v", mira, err)
		}
		mira.DesiredState = DesiredStateOnline
		putTestMember(t, js.api, *mira)
		miraTok, err := js.api.mintAgentToken(seedMiraID, "", 3600)
		if err != nil {
			t.Fatal(err)
		}
		_, hangUp := openCancelableStream(t, http.DefaultClient, js.srv.URL+"/api/events", miraTok)
		awaitOnline(t, js.api, seedMiraID)
		code, body, res := registerBrowser(t, js, nil, first, 0x21)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("first browser: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		browser := js.channelClientFor(t, 0x21)
		if code, body := channelCall(t, browser, "GET", "/api/channel/status", first, ""); code != http.StatusOK ||
			!strings.Contains(body, `"migration_complete":false`) || !strings.HasSuffix(body, `,"auto_enforce_pending":true}`) {
			t.Fatalf("status while a member is on the old connection: want pending, got %d %s", code, body)
		}

		hangUp()
		awaitOffline(t, js.api, seedMiraID)
		code, body, again := registerBrowser(t, js, browser, first, 0x21)
		if want := browserKeyTurnedOnBody(res.KeyID, again.Token); code != http.StatusOK || again.Token == "" || body != want {
			t.Fatalf("the same key again after the move: want 200 %s, got %d %s", want, code, body)
		}
		if code, body := channelCall(t, browser, "GET", "/api/channel/status", again.Token, ""); code != http.StatusOK ||
			!strings.HasPrefix(body, `{"enforce":true,`) || strings.Contains(body, "auto_enforce_pending") {
			t.Errorf("status after it turned on: want enforce and no pending, got %d %s", code, body)
		}
		if code, body, _ := registerBrowser(t, js, browser, again.Token, 0x21); code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Errorf("the same key once more: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
	})

	t.Run("off on the server host before the activation: nothing turns it on, and the status says nothing is pending", func(t *testing.T) {
		js, claim := newFreshStation(t)
		js.hostCLI(t, "off")
		first := activate(t, js, claim)
		if v, err := js.dal.GetSetting(settingChannelAutoEnforce); err != nil || v != nil {
			t.Fatalf("first-run mark: want none, got %v %v", v, err)
		}
		code, body, res, _ := joinThenPresent(t, js, first, 0x21)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("first browser through the channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if code, body := js.call(t, "GET", "/api/channel/status", first); code != http.StatusOK || strings.Contains(body, "auto_enforce_pending") {
			t.Errorf("status: want no pending, got %d %s", code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
		}
	})

	t.Run("turned on and then off on the server host: a browser joining afterwards leaves it off", func(t *testing.T) {
		js, claim := newFreshStation(t)
		activate(t, js, claim)
		js.hostCLI(t, "on")
		js.hostCLI(t, "off")
		code, body, res, _ := joinThenPresent(t, js, js.signInDirect(t), 0x21)
		if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
			t.Fatalf("a browser after on and off, through the channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
		}
		if out := js.hostCLI(t); out != cliStatusOff {
			t.Errorf("host status: got %q", out)
		}
	})
}

func TestAStationUpgradedFromAnEarlierVersionNeverTurnsEnforceModeOnByItself(t *testing.T) {
	// newJoinedStation sets the password the way a station that existed before
	// this version has it: no first-run activation.
	js := newJoinedStation(t)
	code, body, res := registerBrowser(t, js, js.browser, js.signInDirect(t), 0x21)
	if code != http.StatusOK || body != browserKeyBody(res.KeyID) {
		t.Fatalf("a joined browser presenting its key through the channel: want 200 %s, got %d %s", browserKeyBody(res.KeyID), code, body)
	}
	if out := js.hostCLI(t); out != cliStatusOff {
		t.Errorf("host status: got %q", out)
	}
	if code, body := js.call(t, "GET", loginProtectionPath, js.signInDirect(t)); code != http.StatusOK {
		t.Errorf("a direct request: want 200, got %d %s", code, body)
	}
}

// Two joined browsers presenting their keys through the channel at the same
// moment turn enforce mode on once: the token the one that turned it on was
// handed keeps working. The other's credential may already have stopped
// verifying when it is checked.
func TestTwoFirstBrowsersAtOnceTurnEnforceModeOnOnce(t *testing.T) {
	for round := 0; round < 5; round++ {
		js, claim := newFreshStation(t)
		first := activate(t, js, claim)
		type answer struct {
			seed byte
			code int
			body string
			res  channelBrowserKeyResultDTO
		}
		clients := map[byte]*http.Client{}
		for _, seed := range []byte{0x21, 0x22} {
			if code, body, res := registerBrowser(t, js, nil, first, seed); code != http.StatusOK || body != browserKeyBody(res.KeyID) {
				t.Fatalf("round %d: direct registration: %d %s", round, code, body)
			}
			clients[seed] = js.channelClientFor(t, seed)
		}
		answers := make(chan answer, 2)
		start := make(chan struct{})
		for _, seed := range []byte{0x21, 0x22} {
			go func() {
				<-start
				code, body, res := registerBrowser(t, js, clients[seed], first, seed)
				answers <- answer{seed, code, body, res}
			}()
		}
		close(start)
		var turnedOn []answer
		for range 2 {
			a := <-answers
			switch {
			case a.code == http.StatusOK && a.res.Token != "":
				turnedOn = append(turnedOn, a)
			case a.code == http.StatusOK && a.body == browserKeyBody(a.res.KeyID):
			case a.code == http.StatusUnauthorized && a.body == invalidTokenBody:
			default:
				t.Fatalf("round %d: unexpected answer %d %s", round, a.code, a.body)
			}
		}
		if len(turnedOn) != 1 {
			t.Fatalf("round %d: want exactly one answer that turned enforce mode on, got %d", round, len(turnedOn))
		}
		if code, body := channelCall(t, clients[turnedOn[0].seed], "GET", loginProtectionPath, turnedOn[0].res.Token, ""); code != http.StatusOK {
			t.Errorf("round %d: the token the turn-on handed back: want 200, got %d %s", round, code, body)
		}
	}
}
