package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestMintWardenToken(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	token, err := api.mintWardenToken(Member{ID: "m-box", Kind: machineKind})
	if err != nil {
		t.Fatalf("mintWardenToken: %v", err)
	}
	claims, err := verifyJWT(token, api.keys.signingSecret(), time.Now().Unix())
	if err != nil {
		t.Fatalf("verify minted token: %v", err)
	}
	if claims["sub"] != "m-box" || claims["scope"] != "agent" {
		t.Fatalf("claims = %v, want sub m-box and agent scope", claims)
	}
	iat, iatOK := claims["iat"].(float64)
	exp, expOK := claims["exp"].(float64)
	if !iatOK || !expOK || exp-iat != float64(api.wardenCredLifetimeValue()) {
		t.Fatalf("warden claims = %v, want exp exactly warden credential lifetime after iat", claims)
	}
	if _, ok := claims["machine_id"]; ok {
		t.Fatalf("warden claims unexpectedly carry machine_id: %v", claims)
	}
	if _, err := api.mintWardenToken(Member{ID: "agent-1", Kind: KindStaff}); err == nil {
		t.Fatal("a non-warden member must not receive a permanent token")
	}
}

func TestMintMemberToken(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	token, err := api.mintMemberToken(Member{ID: "mira", DesiredMachineID: "m-lab"}, 3600)
	if err != nil {
		t.Fatalf("mintMemberToken: %v", err)
	}

	claims, err := verifyJWT(token, api.keys.signingSecret(), time.Now().Unix())
	if err != nil {
		t.Fatalf("verify minted member token: %v", err)
	}
	if claims["sub"] != "mira" || claims["scope"] != "agent" || claims["machine_id"] != "m-lab" {
		t.Fatalf("claims = %v, want mira/agent/m-lab", claims)
	}
	iat, iatOK := claims["iat"].(float64)
	exp, expOK := claims["exp"].(float64)
	if !iatOK || !expOK || exp-iat != 3600 {
		t.Fatalf("claims = %v, want an expiry exactly 3600 seconds after iat", claims)
	}

	unplaced, err := api.mintMemberToken(Member{ID: "mira"}, 3600)
	if err != nil {
		t.Fatalf("mintMemberToken without placement: %v", err)
	}
	unplacedClaims, err := verifyJWT(unplaced, api.keys.signingSecret(), time.Now().Unix())
	if err != nil {
		t.Fatalf("verify unplaced member token: %v", err)
	}
	if _, ok := unplacedClaims["machine_id"]; ok {
		t.Fatalf("unplaced member claims unexpectedly carry machine_id: %v", unplacedClaims)
	}
}

func TestHandleLoginApiLoginPost(t *testing.T) {
	t.Run("the owner password answers 200 and a bearer owner token", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	t.Run("the minted token opens an owner-gated row", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		_, minted := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`"}`)
		token, _ := minted["token"].(string)

		status, data := apiJSON(t, h, "GET", "/api/auth/mfa", token, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"offered":     false,
			"enrolled":    false,
			"secret":      nil,
			"otpauth_uri": nil,
		})
	})

	t.Run("the owner password plus a live code answers 200 while a factor is armed", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		secret := apiTestArmMFA(t, api, d)

		status, data := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`","code":"`+apiTestTOTPCode(t, secret)+`"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
	})

	t.Run("a request missing `password` answers 422", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/login", "", `{}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: password")
	})

	t.Run("a request on a server with no signing secret answers 401 naming the configuration", func(t *testing.T) {
		_, h, _, _ := newAPITestStackWithoutSigningSecret(t)

		status, data := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "auth not configured")
	})

	t.Run("a wrong password answers 401 naming neither factor", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/login", "", `{"password":"not-the-password"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid password or code")
	})

	t.Run("a password with no password ever set answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestStack(t)

		status, data := apiJSON(t, h, "POST", "/api/login", "", `{"password":"anything-at-all"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid password or code")
	})

	t.Run("the right password with a wrong code answers 401 with the same refusal", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		apiTestArmMFA(t, api, d)

		status, data := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`","code":"000000"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid password or code")
	})

	t.Run("the right password with a wrong code hands the assistant alert one refusal to report", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		apiTestArmMFA(t, api, d)
		reported := make(chan int, 4)
		api.authAlertDeliver = func(count int) { reported <- count }

		status, data := apiJSON(t, h, "POST", "/api/login", "",
			`{"password":"`+apiTestOwnerPassword+`","code":"000000"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "invalid password or code")

		select {
		case count := <-reported:
			if count != 1 {
				t.Fatalf("want 1 refusal folded into the alert, got %d", count)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the refusal reported nothing to the assistant alert")
		}
	})

	// The refusal floor is a wait, and a wait must not hold the one write
	// connection: while a wrong-code login sits in its floor, another request's
	// write still answers at once. The alert hand-off marks the refusal as
	// decided; the floor starts right after it.
	for _, shape := range windowDALShapes {
		t.Run(shape+": a write answers at once while a wrong-code login waits out its floor", func(t *testing.T) {
			const floor, answerWithin = 2 * time.Second, 500 * time.Millisecond
			d, _, _ := windowDAL(t, shape)
			api, h, _, owner := newAPITestServerOn(t, d)
			apiTestArmMFA(t, api, d)
			api.credentialFailureFloor = floor
			refused := make(chan struct{}, 1)
			api.authAlertDeliver = func(int) { refused <- struct{}{} }
			dalPutTask(t, d, windowOpenTask("T-1"))

			login := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				login <- apiRequest(t, h, "POST", "/api/login", "",
					`{"password":"`+apiTestOwnerPassword+`","code":"000000"}`)
			}()
			select {
			case <-refused:
			case <-time.After(floor):
				t.Fatal("the wrong-code login never reached its refusal")
			}
			time.Sleep(300 * time.Millisecond)

			start := time.Now()
			status, data := windowJSON(t, h, "POST", "/api/tasks/T-1/priority", owner, `{"priority":"low"}`)
			took := time.Since(start)

			if status != http.StatusOK {
				t.Fatalf("want 200, got %d (%v)", status, data)
			}
			if took > answerWithin {
				t.Fatalf("the write answered after %v, want within %v: it waited behind the login's floor", took, answerWithin)
			}
			rec := <-login
			if rec.Code != http.StatusUnauthorized ||
				rec.Body.String() != `{"error":{"code":"unauthorized","message":"invalid password or code"}}` {
				t.Fatalf("login: want 401 invalid password or code, got %d %s", rec.Code, rec.Body.String())
			}
		})
	}

	t.Run("attempts beyond the in-flight cap answer 429 with a one-second Retry-After", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		api.credentialFailureFloor = 2 * time.Second

		type answer struct {
			code       int
			retryAfter string
			body       string
		}
		answers := make(chan answer, 8)
		var wg sync.WaitGroup
		for i := 0; i < 8; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				req := httptest.NewRequest("POST", "/api/login", strings.NewReader(`{"password":"wrong"}`))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				answers <- answer{rec.Code, rec.Header().Get("Retry-After"), rec.Body.String()}
			}()
		}
		wg.Wait()
		close(answers)
		throttled := 0
		for got := range answers {
			switch got.code {
			case 429:
				throttled++
				if got.retryAfter != "1" {
					t.Fatalf("Retry-After: want \"1\", got %q", got.retryAfter)
				}
				if got.body != `{"error":{"code":"client_error","message":"too many failed credential attempts; retry in 1s"}}` {
					t.Fatalf("throttled body: %q", got.body)
				}
			case 401:
				if got.body != `{"error":{"code":"unauthorized","message":"invalid password or code"}}` {
					t.Fatalf("refused body: %q", got.body)
				}
			default:
				t.Fatalf("want 401 or 429, got %d (%s)", got.code, got.body)
			}
		}
		if throttled != 4 {
			t.Fatalf("want 4 of 8 concurrent attempts refused for concurrency, got %d", throttled)
		}
	})
}

// apiTestLoginLink switches login links on and mints one the way the
// `ocserverd login-link` host subcommands do, answering with the code.
func apiTestLoginLink(t *testing.T, d *DAL, now int64) string {
	t.Helper()
	if err := d.PutSetting(settingLoginLinkEnabled, "true"); err != nil {
		t.Fatalf("enable login links: %v", err)
	}
	code, err := mintLoginLink(d, now)
	if err != nil {
		t.Fatalf("mintLoginLink: %v", err)
	}
	return code
}

func TestHandleRedeemLoginLinkApiAuthLoginLinkPost(t *testing.T) {
	const denied = "login link is invalid, expired, or already used"
	redeem := func(t *testing.T, h http.Handler, code string) (int, map[string]any) {
		t.Helper()
		return apiJSON(t, h, "POST", "/api/auth/login-link", "", `{"code":"`+code+`"}`)
	}
	wantOwnerToken := func(t *testing.T, h http.Handler, code string) map[string]any {
		t.Helper()
		status, data := redeem(t, h, code)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 86400,
			"owner_id":   "owner",
		})
		return data
	}
	wantDenied := func(t *testing.T, h http.Handler, code string) {
		t.Helper()
		status, data := redeem(t, h, code)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", denied)
	}

	t.Run("a freshly minted code answers 200 and an owner token that opens an owner-gated row", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		code := apiTestLoginLink(t, d, time.Now().Unix())

		data := wantOwnerToken(t, h, code)

		token, _ := data["token"].(string)
		status, data := apiJSON(t, h, "GET", "/api/auth/mfa", token, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"offered":     false,
			"enrolled":    false,
			"secret":      nil,
			"otpauth_uri": nil,
		})
	})

	t.Run("a code redeemed once answers 401 the second time", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		code := apiTestLoginLink(t, d, time.Now().Unix())
		wantOwnerToken(t, h, code)

		wantDenied(t, h, code)
	})

	t.Run("a code minted more than ten minutes ago answers 401 and one minted nine minutes ago 200", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		expired := apiTestLoginLink(t, d, time.Now().Unix()-601)

		wantDenied(t, h, expired)

		wantOwnerToken(t, h, apiTestLoginLink(t, d, time.Now().Unix()-540))
	})

	t.Run("a stored code answers 401 while login links are disabled and 200 once enabled", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		code, err := mintLoginLink(d, time.Now().Unix())
		if err != nil {
			t.Fatalf("mintLoginLink: %v", err)
		}

		wantDenied(t, h, code)

		if err := d.PutSetting(settingLoginLinkEnabled, "true"); err != nil {
			t.Fatalf("enable login links: %v", err)
		}
		wantOwnerToken(t, h, code)
	})

	t.Run("a wrong code answers 401 and leaves the real code redeemable", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		code := apiTestLoginLink(t, d, time.Now().Unix())

		wantDenied(t, h, "not-the-minted-code")

		wantOwnerToken(t, h, code)
	})

	t.Run("loading the page with the code in its query leaves the code redeemable", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		code := apiTestLoginLink(t, d, time.Now().Unix())

		page := apiRequestAt(t, h, http.MethodGet, "/?login="+code, "station.example.com", "", "")
		if page.Code != http.StatusOK {
			t.Fatalf("GET /?login= status = %d, want 200", page.Code)
		}

		wantOwnerToken(t, h, code)
	})

	t.Run("minting a second code makes the first answer 401 and the second 200", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		first := apiTestLoginLink(t, d, time.Now().Unix())
		second := apiTestLoginLink(t, d, time.Now().Unix())

		wantDenied(t, h, first)

		wantOwnerToken(t, h, second)
	})

	t.Run("a valid code answers 200 without a TOTP code while a factor is armed", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		apiTestArmMFA(t, api, d)
		code := apiTestLoginLink(t, d, time.Now().Unix())

		wantOwnerToken(t, h, code)
	})

	t.Run("a stored code row that does not parse answers 401 with the same refusal", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		apiTestLoginLink(t, d, time.Now().Unix())
		if err := d.PutSetting(settingLoginLink, "not-json"); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}

		wantDenied(t, h, "anything")
	})

	t.Run("a refusal waits out the failure floor while a success answers at once", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		const floor = 700 * time.Millisecond
		api.credentialFailureFloor = floor
		code := apiTestLoginLink(t, d, time.Now().Unix())

		start := time.Now()
		wantDenied(t, h, "not-the-minted-code")
		if took := time.Since(start); took < floor {
			t.Fatalf("refusal answered after %v, want at least %v", took, floor)
		}

		start = time.Now()
		wantOwnerToken(t, h, code)
		if took := time.Since(start); took >= floor {
			t.Fatalf("success answered after %v, want under %v", took, floor)
		}
	})

	// The four-slot cap and its 429 body are the ones /api/login documents
	// (TestHandleLoginApiLoginPost).
	t.Run("attempts beyond the in-flight cap answer 429 with a one-second Retry-After", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		api.credentialFailureFloor = 2 * time.Second
		apiTestLoginLink(t, d, time.Now().Unix())

		type answer struct {
			code       int
			retryAfter string
			body       string
		}
		answers := make(chan answer, 8)
		var wg sync.WaitGroup
		for i := 0; i < 8; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				rec := apiRequest(t, h, "POST", "/api/auth/login-link", "", `{"code":"wrong"}`)
				answers <- answer{rec.Code, rec.Header().Get("Retry-After"), rec.Body.String()}
			}()
		}
		wg.Wait()
		close(answers)
		throttled := 0
		for got := range answers {
			switch got.code {
			case 429:
				throttled++
				if got.retryAfter != "1" {
					t.Fatalf("Retry-After: want \"1\", got %q", got.retryAfter)
				}
				if got.body != `{"error":{"code":"client_error","message":"too many failed credential attempts; retry in 1s"}}` {
					t.Fatalf("throttled body: %q", got.body)
				}
			case 401:
				if got.body != `{"error":{"code":"unauthorized","message":"login link is invalid, expired, or already used"}}` {
					t.Fatalf("refused body: %q", got.body)
				}
			default:
				t.Fatalf("want 401 or 429, got %d (%s)", got.code, got.body)
			}
		}
		if throttled != 4 {
			t.Fatalf("want 4 of 8 concurrent attempts refused for concurrency, got %d", throttled)
		}
	})

	t.Run("a valid code answers 429 while refused /api/login attempts hold every slot, and 200 after", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		api.credentialFailureFloor = 2 * time.Second
		code := apiTestLoginLink(t, d, time.Now().Unix())

		var logins sync.WaitGroup
		for i := 0; i < 4; i++ {
			logins.Add(1)
			go func() {
				defer logins.Done()
				apiRequest(t, h, "POST", "/api/login", "", `{"password":"wrong"}`)
			}()
		}
		deadline := time.Now().Add(time.Second)
		for api.loginThrottle.inFlight.Load() < 4 {
			if time.Now().After(deadline) {
				t.Fatal("the refused logins never held all four slots")
			}
			time.Sleep(5 * time.Millisecond)
		}

		rec := apiRequest(t, h, "POST", "/api/auth/login-link", "", `{"code":"`+code+`"}`)
		if rec.Code != 429 || rec.Header().Get("Retry-After") != "1" ||
			rec.Body.String() != `{"error":{"code":"client_error","message":"too many failed credential attempts; retry in 1s"}}` {
			t.Fatalf("want 429 with Retry-After 1, got %d %q %s", rec.Code, rec.Header().Get("Retry-After"), rec.Body.String())
		}

		logins.Wait()
		wantOwnerToken(t, h, code)
	})

	t.Run("concurrent redemptions of one code admit exactly one", func(t *testing.T) {
		_, h, d, _ := newAPITestServer(t)
		for round := 0; round < 20; round++ {
			code := apiTestLoginLink(t, d, time.Now().Unix())
			statuses := make(chan int, 4)
			start := make(chan struct{})
			var wg sync.WaitGroup
			for i := 0; i < 4; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					statuses <- apiRequest(t, h, "POST", "/api/auth/login-link", "", `{"code":"`+code+`"}`).Code
				}()
			}
			close(start)
			wg.Wait()
			close(statuses)
			counts := map[int]int{}
			for s := range statuses {
				counts[s]++
			}
			if counts[200] != 1 || counts[401] != 3 {
				t.Fatalf("round %d: want one 200 and three 401, got %v", round, counts)
			}
		}
	})

	t.Run("a request missing `code` answers 422", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/auth/login-link", "", `{}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: code")
	})

	t.Run("a valid code on a server with no signing secret answers 401 naming the configuration", func(t *testing.T) {
		_, h, d, _ := newAPITestStackWithoutSigningSecret(t)
		code := apiTestLoginLink(t, d, time.Now().Unix())

		status, data := redeem(t, h, code)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "auth not configured")
	})
}

func TestHandleMintApiMintPost(t *testing.T) {
	t.Run("an owner minting for a staff member answers 200 and a bearer token for that member", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/mint", owner,
			`{"member_id":"mira","ttl_days":7}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 604800,
			"owner_id":   "mira",
		})
	})

	t.Run("a ttl over the ceiling answers 200 capped at 400 days", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/mint", owner,
			`{"member_id":"mira","ttl_days":9999}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"token":      apiAnyString,
			"token_type": "bearer",
			"expires_in": 34560000,
			"owner_id":   "mira",
		})
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/mint", "", `{"member_id":"mira","ttl_days":7}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("an authenticated admin_agent identity answers 403 because this row requires owner", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")

		status, data := apiJSON(t, h, "POST", "/api/mint", admin, `{"member_id":"mira","ttl_days":7}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	t.Run("a request missing `ttl_days` answers 422", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/mint", owner, `{"member_id":"mira"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: ttl_days")
	})

	t.Run("a member that is not on the roster answers 404", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/mint", owner,
			`{"member_id":"ghost","ttl_days":7}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "member 'ghost' not found")
	})
}

func TestHandleBootstrapApiBootstrapPost(t *testing.T) {
	t.Run("a spawn naming a member answers 200 with that member's boot package and a token", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `{"member_id":"mira"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"role":    "assistant",
			"name":    "Mira",
			"context": apiAnyString,
			"token":   apiAnyString,
		})
		token, ok := data["token"].(string)
		if !ok || token == "" {
			t.Fatalf("bootstrap token: want a non-empty string, got %#v", data["token"])
		}
		claims, err := verifyJWT(token, api.keys.signingSecret(), time.Now().Unix())
		if err != nil {
			t.Fatalf("verify member token: %v", err)
		}
		if claims["sub"] != "mira" || claims["scope"] != "agent" || claims["machine_id"] != ServerSelfHost {
			t.Fatalf("member token claims = %v, want mira/agent/%s", claims, ServerSelfHost)
		}
	})

	t.Run("a role-only request answers 200 and a null token", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `{"role":"assistant"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"role":    "assistant",
			"name":    "Assistant",
			"context": apiAnyString,
			"token":   nil,
		})
	})

	t.Run("an empty body answers 200 on the default role", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `{}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"role":    "assistant",
			"name":    "Assistant",
			"context": apiAnyString,
			"token":   nil,
		})
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", "", `{"member_id":"mira"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", agent, `{"member_id":"mira"}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
	})

	t.Run("a body that is not JSON answers 422 without reaching the roster", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `not json`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"invalid request body: invalid character 'o' in literal null (expecting 'u')")
	})

	t.Run("a member that is not on the roster answers 404", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `{"member_id":"ghost"}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "member 'ghost' not found")
	})

	t.Run("a role nobody defines answers 404 naming the role", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "POST", "/api/bootstrap", owner, `{"role":"nosuchrole"}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "role 'nosuchrole' not found")
	})
}

func TestNoteTokenKeyObservation(t *testing.T) {
	api, h, d, owner := newAPITestServer(t)
	machineID, credential := apiTestMachineCredential(t, h, owner, "Studio Mac")

	stream := apiEventsStream(t, h, credential, "")
	m, err := d.GetMember(machineID)
	if err != nil {
		t.Fatalf("GetMember: %v", err)
	}
	if m == nil || m.TokenKeyID != "k-legacy" {
		t.Fatalf("machine token key = %+v, want k-legacy", m)
	}
	stream.stop()
	api.tokenKeyObsMu.Lock()
	_, machineMemoized := api.tokenKeyObs[machineID]
	_, agentMemoized := api.tokenKeyObs[apiTestPlainAgentID]
	api.tokenKeyObsMu.Unlock()
	if !machineMemoized || agentMemoized {
		t.Fatalf("token-key memo = %v, want only the machine identity", api.tokenKeyObs)
	}

	agentStream := apiEventsStream(t, h, apiTestAgentToken(t, api, apiTestPlainAgentID, ""), "")
	agentStream.stop()
	api.tokenKeyObsMu.Lock()
	_, agentMemoized = api.tokenKeyObs[apiTestPlainAgentID]
	api.tokenKeyObsMu.Unlock()
	if agentMemoized {
		t.Fatal("a non-warden observation must not be memoized")
	}

	t.Run("a direct machine observation records the signing key and memo", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		machineID, _ := apiTestMachineCredential(t, h, owner, "Direct observation")

		api.noteTokenKeyObservation(map[string]any{"sub": machineID}, "k-legacy")

		m, err := d.GetMember(machineID)
		if err != nil {
			t.Fatalf("GetMember: %v", err)
		}
		if m == nil || m.TokenKeyID != "k-legacy" {
			t.Fatalf("machine token key = %+v, want k-legacy", m)
		}
		api.tokenKeyObsMu.Lock()
		obs, memoized := api.tokenKeyObs[machineID]
		api.tokenKeyObsMu.Unlock()
		if !memoized || obs.keyID != "k-legacy" {
			t.Fatalf("direct observation memo = %+v, %v; want k-legacy", obs, memoized)
		}
	})
}

func TestAskMachineToRenewIfStale(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	api.keys = newKeyring([]signingKey{
		{ID: "k-old", Key: []byte("old-secret")},
		{ID: "k-new", Key: []byte("new-secret")},
	}, "k-new")
	api.keyRenewClock = func() time.Time { return time.Unix(1700000000, 0) }
	api.rememberTokenKey("m-box", tokenKeyObservation{keyID: "k-old"})
	if _, err := api.hub.Connect("m-box", "m-box"); err != nil {
		t.Fatalf("Connect: %v", err)
	}

	api.askMachineToRenewIfStale("m-box", "k-old")
	if got := api.hub.PendingWardenCommands("m-box"); got != 1 {
		t.Fatalf("pending renew commands = %d, want 1", got)
	}
	queued := api.hub.DrainWardenCommands("m-box")
	if len(queued) != 1 || queued[0].Subject != "m-box" {
		t.Fatalf("queued renew command = %+v, want one command for m-box", queued)
	}
	digest, ok := decodeWardenCommandFrame(queued[0].Frame)
	if !ok || digest != (wardenCommandDigest{Verb: reconcileCmdRenew, MemberID: "m-box"}) {
		t.Fatalf("renew frame digest = %+v, %v", digest, ok)
	}

	api.rememberTokenKey("m-box", tokenKeyObservation{keyID: "k-old"})
	api.askMachineToRenewIfStale("m-box", "k-new")
	if got := api.hub.PendingWardenCommands("m-box"); got != 0 {
		t.Fatalf("current-key renew commands = %d, want 0", got)
	}
}

func TestClaimRenewAsk(t *testing.T) {
	now := time.Unix(1700000000, 0)
	api := &apiServer{keyRenewClock: func() time.Time { return now }}
	api.rememberTokenKey("m-box", tokenKeyObservation{keyID: "k-old"})
	if !api.claimRenewAsk("m-box", "k-old") {
		t.Fatal("the first ask for a key must win")
	}
	if api.claimRenewAsk("m-box", "k-old") {
		t.Fatal("a second ask inside the interval must be refused")
	}
	if api.claimRenewAsk("m-box", "k-new") {
		t.Fatal("an ask for a different key must not use the old memo")
	}
	now = now.Add(renewAskInterval)
	if !api.claimRenewAsk("m-box", "k-old") {
		t.Fatal("an ask at the interval boundary must be allowed")
	}
}

func TestKeyRenewNow(t *testing.T) {
	want := time.Unix(1700000000, 123)
	api := &apiServer{keyRenewClock: func() time.Time { return want }}
	if got := api.keyRenewNow(); !got.Equal(want) {
		t.Fatalf("keyRenewNow() = %v, want %v", got, want)
	}
}

func TestRememberTokenKey(t *testing.T) {
	api := &apiServer{}
	api.rememberTokenKey("m-box", tokenKeyObservation{keyID: "k-old"})
	api.tokenKeyObsMu.Lock()
	got := api.tokenKeyObs["m-box"]
	api.tokenKeyObsMu.Unlock()
	if got.keyID != "k-old" || !got.renewAskedAt.IsZero() {
		t.Fatalf("first memo = %+v, want k-old with no ask stamp", got)
	}

	askedAt := time.Unix(1700000000, 0)
	api.rememberTokenKey("m-box", tokenKeyObservation{keyID: "k-new", renewAskedAt: askedAt})
	api.tokenKeyObsMu.Lock()
	got = api.tokenKeyObs["m-box"]
	api.tokenKeyObsMu.Unlock()
	if got.keyID != "k-new" || !got.renewAskedAt.Equal(askedAt) {
		t.Fatalf("replacement memo = %+v, want k-new at %v", got, askedAt)
	}
}
