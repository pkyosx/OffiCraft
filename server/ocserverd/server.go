package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"shared"
	"strings"
	"syscall"
	"time"
)

// A var so bin/build can stamp it at link time (-X main.appVersion=…); an
// official package (bin/release) stamps the GitHub Release tag, which
// release_check.go compares against the newest release.
var appVersion = unstampedAppVersion

// unstampedAppVersion is what a self-build (bin/build without $OC_APP_VERSION,
// e.g. a from-source install) reports.
const unstampedAppVersion = "0.0.0"

// Stamped at link time by bin/build (-ldflags -X); when set they win over the
// CWD git probe — the running code's identity is the binary's own build.
var (
	buildSHA  string
	buildTime string
)

func gitSHA() string {
	if buildSHA != "" {
		return buildSHA
	}
	out, err := gitOutput("rev-parse", "--short", "HEAD")
	if err != nil || out == "" {
		return "unknown"
	}
	return out
}

func gitTime() string {
	if buildTime != "" {
		return buildTime
	}
	// Not `git show -s`: it still computes the diff with rename detection, which
	// costs ~0.1s on a commit that adds or removes large files, and every test
	// server pays it.
	out, err := gitOutput("log", "-1", "--format=%cI", "HEAD")
	if err != nil {
		return ""
	}
	return out
}

func gitOutput(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", args...).Output()
	return strings.TrimSpace(string(out)), err
}

// Hand-written beside the generated types on purpose: the probe contract pins
// field ORDER and serialises null (never omitted), while the generated structs
// sort optional fields and use omitempty.

type healthDTO struct {
	Status string `json:"status"`
}

type versionDTO struct {
	Version         string  `json:"version"`
	GitSHA          string  `json:"git_sha"`
	GitTime         *string `json:"git_time"`
	CatalogHash     string  `json:"catalog_hash"`
	UpdateAvailable bool    `json:"update_available"`
	LatestVersion   *string `json:"latest_version"`
	// OMITTED (not null) when no update check has ever succeeded, so such a station
	// serves the exact bytes it served before this field existed.
	UpdateCheckedOKAt *string `json:"update_checked_ok_at,omitempty"`
}

// The bare `/version` deploy probe; autodeploy reads `sha`.
type probeVersionDTO struct {
	Version     string `json:"version"`
	SHA         string `json:"sha"`
	CatalogHash string `json:"catalog_hash"`
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	raw, err := json.Marshal(body)
	if err != nil {
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
}

// The closed error-envelope code vocabulary. bin/gen-shared-values renders it
// to docs/design/api-error-envelope.codes.json, which the frontend's mock seam
// and the conformance suite read; a code no table here names must not be
// written by any handler.
var errorCodeByStatus = map[int]string{
	400: "validation_error",
	401: "unauthorized",
	403: "forbidden",
	404: "not_found",
	405: "method_not_allowed",
	409: "conflict",
	422: "validation_error",
	503: "service_unavailable",
}

const (
	errorCodeFallback5xx   = "internal_error"
	errorCodeFallbackOther = "client_error"

	channelRequiredCode = "channel_required"
)

// Codes a refusal carries INSTEAD of its status's code, each with the statuses
// and the condition it appears under (the description is published as-is).
var errorCodesBeyondStatus = map[string]string{
	channelRequiredCode: "403, or 409 on GET /api/events: a request that did not come through the " +
		"encrypted channel while enforce mode is on; the response also carries " + channelRequiredHeader + ": 1",
}

func errorCodeForStatus(status int) string {
	if code, ok := errorCodeByStatus[status]; ok {
		return code
	}
	if status >= 500 {
		return errorCodeFallback5xx
	}
	return errorCodeFallbackOther
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]map[string]string{
		"error": {"code": errorCodeForStatus(status), "message": message},
	})
}

type contextKey string

const claimsContextKey contextKey = "ocserverd.claims"

// Carries WHICH ring key verified the request; requireAuth only hands it down
// and records nothing, because a request is not proof the machine RUNS on that
// credential: a renewing warden presents its CANDIDATE credential before writing
// it to disk (cli/ocwarden/renewapply.go), so recording it here once reported
// "moved to the new key" for a credential the machine never adopted.
const verifyingKeyContextKey contextKey = "ocserverd.verifying_key_id"

func claimsFromContext(ctx context.Context) map[string]any {
	claims, _ := ctx.Value(claimsContextKey).(map[string]any)
	return claims
}

func verifyingKeyFromContext(ctx context.Context) string {
	id, _ := ctx.Value(verifyingKeyContextKey).(string)
	return id
}

// The `?token=` fallback exists because the SPA's EventSource and <img>/<a href>
// blob loads cannot set a header. A present-but-invalid header never falls
// through to the query param.
func extractToken(r *http.Request) string {
	if header := strings.TrimSpace(r.Header.Get("Authorization")); header != "" {
		scheme, rest, found := strings.Cut(header, " ")
		if found && strings.EqualFold(scheme, "bearer") {
			if token := strings.TrimSpace(rest); token != "" {
				return token
			}
		}
		return header
	}
	return r.URL.Query().Get(authTokenQueryParam)
}

// Named because GET /api/chat refuses undeclared query params
// (unknownChatQueryParams) and must know this one is a credential; a second
// spelling there would deny every EventSource and <img src> carrying its token —
// in production only.
const authTokenQueryParam = "token"

// keys is the ring itself, not a key copied out of it: that is what makes a
// rotation take effect on the next request, and removing a key revokes the
// tokens it signed.
// ownerIatFloor is the change-password revocation seam (lifecycle.md §1.3).
// lookup is checked AFTER signature verification, so a forged token never
// reaches a roster read; it also binds every exp-less credential to an active
// warden row — no other signed JWT may become permanent.
func requireAuth(keys *keyring, ownerIatFloor func() int64, lookup func(id string) (*Member, error), next http.Handler) http.Handler {
	return gateAuth(keys, ownerIatFloor, nil, lookup, false, next)
}

// rosterRefusalInHandler skips memberRemovedRefusal for a route whose handler
// answers a roster-removed caller itself (RouteSpec.RosterRefusalInHandler).
// channelKeyActive judges the key an owner token is tied to; nil refuses every
// such token.
func gateAuth(keys *keyring, ownerIatFloor func() int64, channelKeyActive func(keyID string) bool, lookup func(id string) (*Member, error), rosterRefusalInHandler bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if keys == nil || len(keys.verifySecrets()) == 0 {
			writeError(w, http.StatusUnauthorized, "auth not configured")
			return
		}
		token := extractToken(r)
		if token == "" {
			writeError(w, http.StatusUnauthorized, "missing credentials")
			return
		}
		claims, keyID, err := verifyJWTAnyKey(keys, token, time.Now().Unix())
		if err != nil {
			writeError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		if ownerIatFloor != nil {
			if scope, _ := claims["scope"].(string); scope == "owner" {
				iat, ok := claims["iat"].(float64)
				if !ok || int64(iat) < ownerIatFloor() {
					writeError(w, http.StatusUnauthorized, "invalid token")
					return
				}
			}
		}
		if keyID, tied := ownerTokenKeyID(claims); tied && (channelKeyActive == nil || !channelKeyActive(keyID)) {
			writeError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		if agentIatFloorRefusal(claims, lookup) {
			// Named on a header so the process holding the superseded session stops
			// retrying instead of reconnecting forever; the body stays the ordinary one on
			// purpose (authRefusalHeader in authz.go).
			w.Header().Set(authRefusalHeader, refusalAgentSuperseded)
			// Logged because this refusal kills a live session (tmux + model); without the
			// line the owner sees a member's tmux vanish with nothing in the server log.
			sub, _ := claims["sub"].(string)
			iat, _ := claims["iat"].(float64)
			log.Printf("[auth] REFUSED %s: agent credential iat=%d is below its "+
				"member's agent_iat_floor — a newer session of this member has "+
				"reported waking, so this one is superseded. Marked %s: %s; the "+
				"process holding it should stop retrying and shut itself down.",
				sub, int64(iat), authRefusalHeader, refusalAgentSuperseded)
			writeError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		if permanentCredentialRefusal(claims, lookup) {
			writeError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		if !rosterRefusalInHandler {
			if refusal := memberRemovedRefusal(claims, lookup); refusal != "" {
				sub, _ := claims["sub"].(string)
				log.Printf("[auth] REFUSED %s: member has left the roster.", sub)
				writeError(w, http.StatusUnauthorized, refusal)
				return
			}
		}
		if refusal := revocationRefusal(claims, lookup); refusal != "" {
			writeError(w, http.StatusUnauthorized, refusal)
			return
		}
		sub, _ := claims["sub"].(string)
		transportPaths.note(sub, r)
		ctx := context.WithValue(r.Context(), claimsContextKey, claims)
		ctx = context.WithValue(ctx, verifyingKeyContextKey, keyID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func shareSigGate(keys *keyring, verify shareSigVerifier, raw, authed http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if extractToken(r) != "" {
			authed.ServeHTTP(w, r)
			return
		}
		sig := r.URL.Query().Get("sig")
		if sig == "" {
			authed.ServeHTTP(w, r)
			return
		}
		if keys == nil || !verify(keys, r, sig) {
			writeError(w, http.StatusUnauthorized, "invalid signature")
			return
		}
		raw.ServeHTTP(w, r)
	})
}

// Wraps the one production call so it is testable: hand buildHandler any ring
// other than api.keys and a rotation moves the minting half while the verifying
// half stays behind — tokens the server itself refuses, with nothing going red.
func buildAPIHandler(api *apiServer, lookup func(id string) (*Member, error)) (http.Handler, error) {
	var cut func()
	if api.hub != nil {
		cut = api.hub.CutDirectStreams
	}
	api.channelEnforce = newChannelEnforceState(api.dal, api.keys, cut)
	h, err := buildHandlerWithShell(specsFor(api), api.keys, lookup, api.authPasswordChangedAt, api.channelKeyActive, api.channelEnforce.enabled)
	if err != nil {
		return nil, err
	}
	api.channelEnforce.consolePageKeys.closeConns = func(ids []string) {
		if api.channel != nil {
			api.channel.closeKeyConns(ids, nil)
		}
	}
	return api.consolePageCORS(channelEnforceGate(api.channelEnforce, h)), nil
}

func buildHandler(specs []RouteSpec, keys *keyring, lookup func(id string) (*Member, error), ownerIatFloor func() int64) (http.Handler, error) {
	return buildHandlerWithShell(specs, keys, lookup, ownerIatFloor, nil, nil)
}

// channelOnly (nil = always off) is stamped into the served SPA shell.
func buildHandlerWithShell(specs []RouteSpec, keys *keyring, lookup func(id string) (*Member, error), ownerIatFloor func() int64, channelKeyActive func(keyID string) bool, channelOnly func() bool) (http.Handler, error) {
	mux := http.NewServeMux()
	for _, spec := range specs {
		var h http.Handler = spec.Handler
		if spec.Auth == authGated {
			if spec.Requires != principalMachine {
				h = requirePrincipalClass(spec.Requires, lookup, h)
			}
			h = gateAuth(keys, ownerIatFloor, channelKeyActive, lookup, spec.RosterRefusalInHandler, h)
			if spec.ShareSig != nil {
				h = shareSigGate(keys, spec.ShareSig, spec.Handler, h)
			}
		}
		mux.Handle(spec.Method+" "+spec.Path, h)
	}
	mux.Handle("/", newFallbackHandlerWithShell(specs, webdistFS(), channelOnly))
	return strictTransportSecurity(answerLockInTx(mux)), nil
}

// No includeSubDomains or preload: other services share the parent domain, and
// a preload entry cannot be withdrawn quickly if this ever has to be undone.
const hstsMaxAgeSecs = 86400

// Whether to send it is decided by the Host, the same rule base_scheme uses,
// not by r.TLS or X-Forwarded-Proto: TLS ends at the edge so every request
// arrives plaintext here, and the forwarded header is caller-supplied.
func strictTransportSecurity(next http.Handler) http.Handler {
	value := fmt.Sprintf("max-age=%d", hstsMaxAgeSecs)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !shared.IsLoopbackHost(r.Host) {
			w.Header().Set("Strict-Transport-Security", value)
		}
		next.ServeHTTP(w, r)
	})
}

func specsFor(s *apiServer) []RouteSpec {
	wrapper := &ServerInterfaceWrapper{
		Handler: s,
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			writeError(w, http.StatusUnprocessableEntity, err.Error())
		},
	}
	specs := routeSpecs(wrapper)
	s.catalogHash = catalogHashOf(specs)
	s.mcpTools = mcpToolIndex(specs)
	return specs
}

// A field left out here compiles and keeps its constructor default, so the
// owner's stored value is silently lost on every restart.
func (s *apiServer) adoptSettings(auth authSettings) {
	s.agentTokenTTL = auth.agentTokenTTL
	s.passwordHash = auth.passwordHash
	s.passwordChangedAt = auth.passwordChangedAt
	s.mfaOffered = auth.mfaOffered
	s.totpSecret = auth.totpSecret
	s.totpLastStep = auth.totpLastStep
	s.ctxHigh = auth.ctxHigh
	s.codexCompactionThreshold = auth.codexCompactionThreshold
	s.codexNoticeRound = auth.codexNoticeRound
	s.monitoringRefreshSeconds = auth.monitoringRefreshSeconds
	s.acceleratedGraceSecs = auth.acceleratedGraceSecs
	s.reassignHandoverTimeoutSecs = auth.reassignHandoverTimeoutSecs
	s.runtimeLoginCheckIntervalSecs = auth.runtimeLoginCheckIntervalSecs
	s.runtimeLoginRecheckIntervalSecs = auth.runtimeLoginRecheckIntervalSecs
	s.diskUsageIntervalSecs = auth.diskUsageIntervalSecs
	s.logKeepDays = auth.logKeepDays
	s.wardenCredLifetimeSecs = auth.wardenCredLifetimeSecs
	s.outsourceMaxParallel = auth.outsourceMaxParallel
	s.taskDueSoonLeadMinutes = auth.taskDueSoonLeadMinutes
	s.docCapCharsDuty = auth.docCapCharsDuty
	s.docCapCharsInsight = auth.docCapCharsInsight
	s.docCapCharsManualSop = auth.docCapCharsManualSop
	s.docCapCharsSystemInteraction = auth.docCapCharsSystemInteraction
	s.docCapCharsBootSequence = auth.docCapCharsBootSequence
	s.docCapCharsOffboard = auth.docCapCharsOffboard
	s.loreCapCharsRole = auth.loreCapCharsRole
	s.loreCapCharsManual = auth.loreCapCharsManual
	s.loreCapCharsTitle = auth.loreCapCharsTitle
	s.loreCapCharsBody = auth.loreCapCharsBody
	s.chatBudgetChars = auth.chatBudgetChars
	s.stepNoteCapChars = auth.stepNoteCapChars
	s.secretCardUnretrievedTTLSecs = auth.secretCardUnretrievedTTLSecs
	s.secretCardRetrievedRetentionSecs = auth.secretCardRetrievedRetentionSecs
	s.backupRetain = auth.backupRetain
	s.backupIntervalSecs = auth.backupIntervalSecs
	s.updaterReceiveBeta = auth.updaterReceiveBeta
	s.updaterAutoUpdate = auth.updaterAutoUpdate
	s.updaterCheckIntervalSecs = auth.updaterCheckIntervalSecs
	s.updaterAnnounceFeatures = auth.updaterAnnounceFeatures
	s.ownerName = auth.ownerName
	s.ownerAvatarAttachmentID = auth.ownerAvatarAttachmentID
	s.pushContactEmail = auth.pushContactEmail
	s.displayTheme = auth.displayTheme
	s.displayLanguage = auth.displayLanguage
	s.displayWide = auth.displayWide
	s.developerMode = auth.developerMode
	s.displaySeasonalTheme = auth.displaySeasonalTheme
	s.displayThemeSchedule = auth.displayThemeSchedule
	s.displayThemeSet = auth.displayThemeSet
	s.suggestedRepliesReplyCard = auth.suggestedRepliesReplyCard
	s.suggestedRepliesTaskMessage = auth.suggestedRepliesTaskMessage
	s.suggestedRepliesLoreMessage = auth.suggestedRepliesLoreMessage
	s.suggestedRepliesChat = auth.suggestedRepliesChat
}

// Build identity is captured ONCE so the probes report the RUNNING code's sha:
// an autodeploy that pulls a new sha but fails to restart keeps reporting the old.
func newAPIServer(dal *DAL, hub *Hub, keys *keyring, tokenTTL int64, root assetRoot) *apiServer {
	return newAPIServerWithBuild(dal, hub, keys, tokenTTL, root, gitSHA(), gitTime())
}

func newAPIServerWithBuild(dal *DAL, hub *Hub, keys *keyring, tokenTTL int64, root assetRoot, processSHA, processTime string) *apiServer {
	// Assembly is a WRITE against the store (expiry sweep) and rehydrates the
	// warden-command FIFO into this hub: a second apiServer over a DAL a live one
	// is using would land the same pending command in two hubs.
	if dal != nil && hub != nil {
		hub.BindWardenCommandStore(dal)
	}
	return &apiServer{
		processSHA:                       processSHA,
		processTime:                      processTime,
		dal:                              dal,
		hub:                              hub,
		telemetry:                        newMemStore(),
		gauge:                            newMemStore(),
		accountRateLimits:                newAccountRateLimitStore(),
		activity:                         newActivityStore(),
		machineClaims:                    newMachineClaimStore(),
		channelJoinCodes:                 newMachineClaimStore(),
		passkeyCeremonies:                newPasskeyCeremonyStore(),
		mcpCodes:                         newMcpCodeStore(),
		runtimeLogins:                    newRuntimeLoginStore(),
		runtimeUpgrades:                  newRuntimeUpgradeStore(),
		keys:                             keys,
		ownerTokenTTL:                    tokenTTL,
		agentTokenTTL:                    defaultAgentTokenTTL,
		acceleratedGraceSecs:             acceleratedGraceSecsDefault,
		reassignHandoverTimeoutSecs:      reassignHandoverTimeoutSecsDefault,
		runtimeLoginCheckIntervalSecs:    runtimeLoginCheckIntervalSecsDefault,
		runtimeLoginRecheckIntervalSecs:  runtimeLoginRecheckIntervalSecsDefault,
		diskUsageIntervalSecs:            diskUsageIntervalSecsDefault,
		logKeepDays:                      logKeepDaysDefault,
		updaterCheckIntervalSecs:         updaterCheckIntervalSecsDefault,
		updaterAnnounceFeatures:          true,
		wardenCredLifetimeSecs:           wardenCredLifetimeSecsDefault,
		outsourceMaxParallel:             defaultOutsourceMaxParallel,
		taskDueSoonLeadMinutes:           defaultTaskDueSoonLeadMinutes,
		docCapCharsDuty:                  dutyCapCharsDefault,
		docCapCharsInsight:               contextDocMaxCharsDefault,
		docCapCharsManualSop:             manualSopCapCharsDefault,
		docCapCharsSystemInteraction:     systemInteractionCapCharsDefault,
		docCapCharsBootSequence:          bootSequenceCapCharsDefault,
		docCapCharsOffboard:              offboardCapCharsDefault,
		loreCapCharsRole:                 loreRoleCapCharsDefault,
		loreCapCharsManual:               loreManualCapCharsDefault,
		loreCapCharsTitle:                loreTitleCapCharsDefault,
		loreCapCharsBody:                 loreBodyCapCharsDefault,
		chatBudgetChars:                  chatBudgetCharsDefault,
		stepNoteCapChars:                 stepNoteCapCharsDefault,
		secretCardUnretrievedTTLSecs:     secretCardUnretrievedTTLSecsDefault,
		secretCardRetrievedRetentionSecs: secretCardRetrievedRetentionSecsDefault,
		backupRetain:                     backupRetainDefault,
		backupIntervalSecs:               backupIntervalSecsDefault,
		suggestedRepliesReplyCard:        []string{},
		suggestedRepliesTaskMessage:      []string{},
		suggestedRepliesLoreMessage:      []string{},
		suggestedRepliesChat:             []string{},
		ctxHigh:                          defaultSseContextHigh(),
		root:                             root,
		binHashes:                        bindistBinaryHashes(),
		releaseKeys:                      shared.ReleaseKeys,
		reconcileCfg:                     defaultReconcileConfig(),
		identitySweepAt:                  map[string]float64{},
		channelStartedAt:                 time.Now(),
		channelRestartGrace:              channelRestartGrace,
		receiptPending:                   map[string]pendingReceipt{},
		workerSpawnAt:                    map[string]float64{},
		workerSpawnTarget:                map[string]string{},
		workerSpawnAttempts:              map[string]int{},
		workerReclaimed:                  map[string]bool{},
		robustStops:                      map[string]robustStop{},
		workerMachinePref:                map[string]string{},
		workerMachineBench:               map[string]float64{},
		workerTakeoverBench:              map[string]takeoverBench{},
		workerTakeoverLiftedAt:           map[string]float64{},
	}
}

func defaultRouteSpecs() []RouteSpec {
	return specsFor(newAPIServer(nil, NewHub(), nil, defaultOwnerTokenTTL, "."))
}

// Socket-level keep-alive because a peer that vanishes silently (no FIN/RST)
// leaves SSE heartbeat writes succeeding into the kernel buffer, so neither
// r.Context() nor a write deadline notices (the old ~15 min wedge that pinned a
// member online / 409-on-reconnect). ~30 s to reap; deliberately not more
// aggressive, or transient jitter reaps healthy connections.
var sseKeepAlive = net.KeepAliveConfig{
	Enable:   true,
	Idle:     15 * time.Second,
	Interval: 5 * time.Second,
	Count:    3,
}

type keepAliveConn interface {
	SetKeepAliveConfig(net.KeepAliveConfig) error
}

func applyKeepAlive(c net.Conn) {
	if kc, ok := c.(keepAliveConn); ok {
		_ = kc.SetKeepAliveConfig(sseKeepAlive)
	}
}

// http.Serve(ln, …), unlike ListenAndServe, sets no keep-alive of its own.
type keepAliveListener struct {
	net.Listener
}

func (l keepAliveListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	applyKeepAlive(c)
	return c, nil
}

const stationShutdownTimeout = 5 * time.Second

func cmdServe(env func(string) string, noReconcile, noOutsource bool, out io.Writer) int {
	cfg, dsn, rc := announceResolution("serve", env, out)
	if rc != 0 {
		return rc
	}
	if consolePageOrigin() == "" {
		fmt.Fprintf(out, "[ocserverd] FATAL: this server was built with OC_CONSOLE_PAGE_URL=%q, which cannot be the console page's address: "+
			"it must be https (http for localhost and 127.0.0.1), with the host in lowercase and no default port, query or fragment, and end in /\n", consolePageURL)
		return 1
	}
	dbPath, ok := sqliteFilePath(dsn)
	if !ok {
		fmt.Fprintf(out, "[ocserverd] FATAL: serve supports sqlite DSNs only for now (got %q)\n", dsn)
		return 1
	}
	processSHA, processTime := gitSHA(), gitTime()
	db, err := openSQLite(dbPath)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: open %s: %v\n", dbPath, err)
		return 1
	}
	defer db.Close()
	// Snapshot BEFORE migrations: a migration, not the binary swap, is what can
	// hurt the data, so an update without one takes no snapshot. Never fatal on
	// purpose — a failed backup must not become an outage.
	backupBeforeMigrations(db, dbPath, time.Now(), processSHA)
	if err := runMigrations(db); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: goose up: %v\n", err)
		return 1
	}
	// SQLite silently ignores a malformed pragma, so this check is the only thing
	// that would notice a typo in openSQLite's DSN. Deliberately not fatal.
	if mode, err := assertJournalMode(db, sqliteJournalMode); err != nil {
		fmt.Fprintf(out, "[ocserverd] WARNING: %v — every request will serialise at the database again, and that is this regression's ONLY symptom (T-dd7a)\n", err)
	} else {
		fmt.Fprintf(out, "[ocserverd] journal_mode=%s (reads do not queue behind each other)\n", mode)
	}
	// Opened AFTER the migration: `mode=ro` never creates a file and a read-only
	// connection cannot recover a WAL.
	rdb, err := openSQLiteReadPool(dbPath)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: open read pool %s: %v\n", dbPath, err)
		return 1
	}
	defer rdb.Close()
	dal := NewDALPools(db, rdb)
	attachments := openAttachmentStore(dal, dbPath)
	defer attachments.Close()
	dal.useAttachments(attachments)
	if err := attachments.unavailable; err != nil {
		fmt.Fprintf(out, "[ocserverd] ERROR: %v\n", err)
	}
	if err := seedOutOfBox(dal); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: seed: %v\n", err)
		return 1
	}
	auth, err := loadAuthSettings(dal, cfg, func(msg string) {
		fmt.Fprintf(out, "[ocserverd] settings: %s\n", msg)
	})
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: load settings: %v\n", err)
		return 1
	}
	// Not in loadAuthSettings: the host commands run that too, and
	// `channel-enforce off` counts the keys it revokes itself.
	if earlier, revoked, err := dal.adoptConsolePageURL(); err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: change the console page from an earlier address: %v\n", err)
		return 1
	} else if earlier != "" {
		fmt.Fprintf(out, "[ocserverd] the console page is now %s instead of %s: the %d browser key(s) that joined from the earlier page are revoked, which signs those browsers out\n", consolePageURL, earlier, revoked)
	}
	keys, err := loadKeyring(dal, auth.secret)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: load signing keys: %v\n", err)
		return 1
	}
	api := newAPIServerWithBuild(dal, NewHub(), keys, auth.ownerTokenTTL, ".", processSHA, processTime)
	api.adoptSettings(auth)
	// A conformance/e2e harness seam that re-points the GitHub release pages;
	// normal deployments never set it.
	api.releaseSiteBase = env("OC_RELEASE_SITE_BASE")
	// Re-point ONLY the release announcements (a trial station reading a
	// throwaway repo); the update check and upgrades keep the real releases.
	api.releaseAnnounceRepo = env("OC_RELEASE_ANNOUNCE_REPO")
	api.releaseAPIBase = env("OC_RELEASE_API_BASE")
	api.namespace = cfg.Server.Namespace
	api.binCacheDir = filepath.Join(filepath.Dir(dbPath), "bin")
	api.vault = newSecretVault(vaultKeyPathFor(dbPath))
	// A missing or broken identity key disables only the channel: direct
	// connections are still the supported path, and refusing to start would
	// strand every machine that has not joined.
	if id, err := loadStationChannelIdentity(dbPath, dal); err != nil {
		fmt.Fprintf(out, "[ocserverd] ERROR: encrypted channel disabled: %v\n", err)
		if on, _ := readChannelEnforce(dal); on {
			fmt.Fprintf(out, "[ocserverd] ERROR: enforce mode is on and the encrypted channel is disabled: "+
				"only the enforce allow-list (health, version, console page, share links) can reach this station. "+
				"Put %s back and restart; or run `ocserverd channel-enforce off` on this host, which lets direct "+
				"connections in again unencrypted.\n", channelIdentityPathFor(dbPath))
		}
	} else {
		api.channelID = id
		api.channel = newChannelGateway(api)
		if j, err := loadOrCreateChannelJoin(channelOpaqueKeyPathFor(dbPath)); err != nil {
			fmt.Fprintf(out, "[ocserverd] ERROR: password join disabled: %v\n", err)
		} else {
			api.channelJoin = j
		}
	}
	if n, err := api.reconcileTaskStatusesOnBoot(); err != nil {
		fmt.Fprintf(out, "[ocserverd] WARN: task status boot reconcile: %v\n", err)
	} else if n > 0 {
		fmt.Fprintf(out, "[ocserverd] task status boot reconcile: aligned %d task(s) to derived status\n", n)
	}
	// Runs AFTER the task reconcile above, so a task it just closed is seen closed.
	if n, err := api.reconcileOrphanReplyCardsOnBoot(); err != nil {
		fmt.Fprintf(out, "[ocserverd] WARN: orphan reply-card boot reconcile: %v\n", err)
	} else if n > 0 {
		fmt.Fprintf(out, "[ocserverd] orphan reply-card boot reconcile: retired %d card(s) stranded on closed tasks\n", n)
	}
	if n, err := api.sweepSecretCards(nowSecs(), "boot-reconcile"); err != nil {
		fmt.Fprintf(out, "[ocserverd] WARN: secret-card boot sweep: %v\n", err)
	} else if n > 0 {
		fmt.Fprintf(out, "[ocserverd] secret-card boot sweep: destroyed %d value(s)\n", n)
	}
	claimToken, err := ensureFirstRunClaimToken(dal, auth.passwordHash != "", func(msg string) {
		fmt.Fprintf(out, "[ocserverd] settings: %s\n", msg)
	})
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: claim token: %v\n", err)
		return 1
	}
	handler, err := buildAPIHandler(api, dal.GetMember)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: %v\n", err)
		return 1
	}
	api.loopback = handler
	api.noReconcile = noReconcile
	api.noOutsource = noOutsource
	if noReconcile {
		fmt.Fprintln(out, "[ocserverd] --no-reconcile: reconcile producer disabled (no cadence half, no warden-command dispatch)")
	}
	if noOutsource {
		fmt.Fprintln(out, "[ocserverd] --no-outsource: outsource-assignment scheduler disabled (no cadence half, no event-driven assignment)")
	}
	api.startLifecycleCadence(time.Duration(lifecycleCadenceSecs * float64(time.Second)))
	api.adoptInheritedUpgradeHandoff()
	api.startAutoUpdateCadence(autoUpdateCadence)
	api.startScheduledMessageCadence(scheduledMessageCadence)
	api.startSecretCardSweepCadence(secretCardSweepCadence)
	api.startRuntimeLoginSweep(runtimeLoginSweepPeriod)
	api.startRuntimeUpgradeSweep(runtimeUpgradeSweepPeriod)
	// The watchdog is armed synchronously and deliberately NOT hung off the backup
	// cadence: the failure it exists to catch is "the cadence never ran at all".
	api.backupHealth = armBackupHealth(dal, dbPath, time.Now())
	startBackupHealthWatchdog(api.backupHealth, backupWatchdogCadence)
	startBackupCadence(dal.wdb, dbPath, backupCadence, api.backupHealth, api.processSHA)
	api.startAttachmentUpkeep(dbPath)
	api.startServerDiskUsage(dbPath, stationRootFor(cfg.Server.Namespace))
	// The bind host is hardwired loopback (B2): expose via a tunnel, never a direct
	// non-loopback bind.
	if cfg.Server.PortUnknown {
		cfg.Server.Port = portWithoutConfig(dal, out)
	}
	addr := fmt.Sprintf("%s:%d", defaultHost, cfg.Server.Port)
	api.recoverStaleOnboarding()
	// Bind FIRST, announce second: the old order printed "serving on ..." and then
	// a FATAL on a port clash.
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		fmt.Fprintf(out, "[ocserverd] FATAL: %s\n", bindErrorMessage(cfg.Server.Port, err))
		return 1
	}
	boundAddr := ln.Addr().String()
	api.selfBase = shared.SchemeForHost(boundAddr) + "://" + boundAddr
	_, api.listenPort, _ = net.SplitHostPort(boundAddr)
	if !cfg.Server.PortUnknown {
		rememberPort(dal, cfg.Server.Port, out)
	}
	fmt.Fprintf(out, "ocserverd serving on http://%s\n", boundAddr)
	if claimToken != "" {
		setupURL := firstRunSetupURL(boundAddr, claimToken)
		fmt.Fprintf(out, "[ocserverd] FIRST RUN: no owner password is set — finish setup in a browser by choosing a password (the link carries the one-shot claim code):\n")
		if shouldAutoOpenBrowser(env, stdoutIsTerminal()) {
			go func() {
				time.Sleep(firstRunBrowserDelay)
				popFirstRunBrowser(browserOpener{goos: runtime.GOOS, run: runBrowserCommand}, setupURL, out)
			}()
		} else {
			fmt.Fprintf(out, "[ocserverd]   %s\n", setupURL)
		}
	}
	// A signal shutdown marks the cause before cancelling this context, so active
	// SSE handlers record station-shutdown rather than a peer disconnect. An upgrade
	// marks the same cause but keeps the listener alive until syscall.Exec.
	stationCtx, stationCancel := context.WithCancel(context.Background())
	api.stationCancel = stationCancel
	if api.channel != nil {
		api.channel.start(stationCtx)
	}
	httpServer := &http.Server{
		Handler: handler,
		BaseContext: func(net.Listener) context.Context {
			return stationCtx
		},
	}
	signalCtx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()
	shutdownDone := make(chan struct{})
	go func() {
		<-signalCtx.Done()
		api.beginSignalShutdown()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), stationShutdownTimeout)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
		if api.channel != nil {
			api.channel.close()
		}
		close(shutdownDone)
	}()
	if err := httpServer.Serve(keepAliveListener{ln}); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintf(out, "[ocserverd] FATAL: %v\n", err)
		return 1
	}
	if signalCtx.Err() != nil {
		<-shutdownDone
	}
	return 0
}

// A loud failure is the designed behaviour: never silently bind elsewhere. The
// base URL is hardwired at both ends (launchd plists, install.sh's OC_BASE), so
// an instance that moved its port would strand every installed warden.
func bindErrorMessage(port int, err error) string {
	if errors.Is(err, syscall.EADDRINUSE) {
		return fmt.Sprintf(
			"port %d already in use — another process (very likely another officraft server) holds it. "+
				"Free it, or move this instance: set [server].port in oc.toml, or OC_SERVE_PORT=<other>. "+
				"Find the holder with: lsof -nP -iTCP:%d -sTCP:LISTEN",
			port, port)
	}
	return fmt.Sprintf("cannot bind port %d: %v", port, err)
}
