package main

import (
	"io/fs"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SherClockHolmes/webpush-go"

	"ocserverd/txguard"
	"shared"
)

type apiServer struct {
	processSHA  string
	processTime string
	catalogHash string
	dal         *DAL

	pushHTTPClient webpush.HTTPClient

	webPushSink func(payload webPushPayload)
	hub         *Hub
	telemetry   *memStore
	gauge       *memStore
	activity    *activityStore

	accountRateLimits *accountRateLimitStore
	// serverDisk is the server's own database/backup measurement; nil until the
	// first one finishes.
	serverDisk atomic.Pointer[serverDiskSample]

	machineClaims *machineClaimStore
	// Join codes of the channel install command; never redeemable as claim codes.
	channelJoinCodes  *machineClaimStore
	passkeyCeremonies *passkeyCeremonyStore
	mcpCodes          *mcpCodeStore
	runtimeLogins     *runtimeLoginStore
	runtimeUpgrades   *runtimeUpgradeStore
	// keys is a POINTER on purpose: every gated route shares this one ring, so a
	// rotation is visible process-wide. Read keys.signingSecret() per mint —
	// never cache the []byte it returns across requests.
	keys *keyring
	// tokenKeyObs keeps work done on each authenticated request off the
	// one-connection write pool and the warden command queue; not durable because
	// losing it costs at most one redundant write and one renew per machine.
	tokenKeyObsMu txguard.Mutex
	tokenKeyObs   map[string]tokenKeyObservation

	keyRenewClock func() time.Time

	modelCallNow       func() float64
	modelCallAfterFunc func(time.Duration, func())
	// modelCallDiffObserved is called on every roster-wide model-call diff;
	// nil in production.
	modelCallDiffObserved func()

	modelCallResetsMu    txguard.Mutex
	modelCallResetsArmed map[float64]bool
	// settingsMu guards the LIVE settings fields below: owner endpoints update
	// them IN PLACE while the SSE loop and reconcile cadence read concurrently —
	// read through the accessors, never the bare fields. A writer holds it only
	// to apply values that have already committed (applySettings), never across
	// a DB write: every request's auth gate reads these fields.
	settingsMu txguard.RWMutex
	// settingsWriteMu serialises every writer of the fields below for its whole
	// body: decide, write, then apply. It is what keeps a TOTP code single-use
	// (verify and spend under one hold), what bounds change-password's argon2id
	// to one at a time, and what keeps two writers' applies in commit order. A
	// writer may read the fields while holding it without settingsMu, because
	// no field changes except under both.
	settingsWriteMu txguard.Mutex
	// passwordHash "" = not set: every login is denied until one is written.
	passwordHash string
	// passwordChangedAt is the owner-session revocation cut: owner-scope tokens
	// with iat before it are refused at the auth gate.
	passwordChangedAt int64
	// totpSecret "" = MFA off; totpLastStep is the replay floor (highest step
	// already spent).
	mfaOffered   bool
	totpSecret   string
	totpLastStep int64

	loginThrottle credentialThrottle
	// joinThrottle is the password join's own pool (channel_join.go), so
	// junk join requests cannot make the Owner's logins 429.
	joinThrottle credentialThrottle
	// externalCardThrottle holds only requests with an unknown external link.
	externalCardThrottle credentialThrottle
	externalCardReads    externalReadLimiter
	externalUploads      externalUploadSlots

	credentialFailureFloor time.Duration

	authAlertMu      txguard.Mutex
	authAlertLastAt  time.Time
	authAlertPending int

	authAlertDeliver func(count int)
	joinAlert        joinAlertState
	ownerTokenTTL    int64
	agentTokenTTL    int64

	outsourceMaxParallel   int
	taskDueSoonLeadMinutes int

	docCapCharsDuty      int
	docCapCharsInsight   int
	docCapCharsManualSop int

	docCapCharsSystemInteraction int
	docCapCharsBootSequence      int
	docCapCharsOffboard          int

	loreCapCharsRole   int
	loreCapCharsManual int
	loreCapCharsTitle  int
	loreCapCharsBody   int

	chatBudgetChars int

	stepNoteCapChars int

	secretCardUnretrievedTTLSecs     int
	secretCardRetrievedRetentionSecs int
	// backupRetain is the COCKPIT copy only (GET/PATCH /api/settings). Rotation
	// does NOT read it — backup.go reads the row itself — so a stale value here
	// can only make the settings page lie.
	backupRetain int
	// backupIntervalSecs is the cockpit copy only, like backupRetain: the
	// cadence loop and backup health read the row themselves.
	backupIntervalSecs int

	updaterReceiveBeta bool
	updaterAutoUpdate  bool

	updaterCheckIntervalSecs int

	updaterAnnounceFeatures bool

	ownerName string

	ownerAvatarAttachmentID string

	pushContactEmail string

	displayTheme    string
	displayLanguage string
	externalBaseURL string

	displayWide bool

	developerMode bool

	displaySeasonalTheme bool
	// displayThemeSchedule and suggestedReplies* are REPLACED wholesale on a
	// patch, never mutated in place, so a reader holding a slice under
	// settingsMu can keep it.
	displayThemeSchedule        []ThemeScheduleEntryDTO
	displayThemeSet             string
	externalCardLook            string
	suggestedRepliesReplyCard   []string
	suggestedRepliesTaskMessage []string
	suggestedRepliesLoreMessage []string
	suggestedRepliesChat        []string

	selfBase string
	// listenPort is the port the listener actually bound; "" until serve binds.
	listenPort string
	// namespace ("" = main instance) leaves the server on exactly three surfaces:
	// the install.sh line, the bootstrap/teardown-here child env (OC_NAMESPACE),
	// and terminal_attach_command, which names the `tmux -L` socket.
	namespace string

	ctxHigh                  SseContextHighConfig
	codexCompactionThreshold int // the FINAL round (handover)
	codexNoticeRound         int // the FIRST, soft notice round

	// handoverNoticed: agent id → the boot_ts whose notice was claimed.
	handoverNoticed sync.Map

	startClearedAnchors map[string]sessionAnchorSnapshot
	// startClearedAnchorsMu is held for the whole of clearSessionBootTS,
	// clearSessionBootTSForStart and restoreRefusedStartAnchor. Their callers may
	// hold outsourceMu or reconcileMu; under this lock only the gauge's leaf lock
	// is taken, plus DAL calls.
	startClearedAnchorsMu txguard.Mutex

	// ctxGateDiagLast: actor id → ctxGateDiagState.
	ctxGateDiagLast sync.Map

	monitoringRefreshSeconds int
	// acceleratedGraceSecs is read ONLY through reconcileConfigLive().
	acceleratedGraceSecs int

	reassignHandoverTimeoutSecs     int
	runtimeLoginCheckIntervalSecs   int
	runtimeLoginRecheckIntervalSecs int
	diskUsageIntervalSecs           int
	logKeepDays                     int
	serveLog                        *logRotator
	// wardenCredLifetimeSecs: mintWardenToken stamps exp = iat + this. An exp is
	// fixed at mint time, so lowering it shortens only future credentials.
	wardenCredLifetimeSecs int

	root assetRoot

	binHashes map[string]map[string]string

	backupHealth *backupHealthMonitor

	binCacheDir string
	// vault is nil until serve wires it beside the database; every secret route
	// then answers 503 instead of sealing under a key nobody can find.
	vault *secretVault
	// channelID and channel are nil until serve loads the identity key; the
	// channel entry and the machine key registration then answer 503.
	channelID *channelIdentity
	// channelJoin is nil until serve loads the OPAQUE key material
	// (channel_join.go); password join answers 503 without it.
	channelJoin *channelJoinState
	channel     *channelGateway
	// channelEnforce is nil when the handler was not built by buildAPIHandler
	// (tests); readers then go to the database.
	channelEnforce *channelEnforceState
	// channelMigrationAsks: POST /api/channel/migration/ask-assistant.
	channelMigrationAsks assistantAsks

	// diskCleanupAsks: POST /api/machines/{machine_id}/disk-cleanup/ask-assistant,
	// one subject per machine.
	diskCleanupAsks assistantAsks

	// loreCleanupAsks: POST /api/lore/cleanup/ask-assistant.
	loreCleanupAsks assistantAsks

	// channelAutoEnforceMu: two browsers joining at once turn enforce mode on
	// once; a second turn-on would void the token the first was handed.
	channelAutoEnforceMu txguard.Mutex
	// channelStartedAt / channelRestartGrace: see memberUnseenSinceStart.
	channelStartedAt    time.Time
	channelRestartGrace time.Duration
	// ocwardenFS is a test seam (nil in production → the server platform's
	// bindist). The EXEC seam is the package-level runOcwarden var — do not add
	// a second one here.
	ocwardenFS fs.FS
	// bindist is a test seam for the binary downloads (nil in production →
	// bindistFS()).
	bindist fs.FS

	mcpTools map[string]RouteSpec
	// loopback: tools/call re-enters this mux in-process so the auth gate, RBAC
	// choke and param binding run exactly as for a direct REST call.
	loopback http.Handler
	// reconcileMu is never held at the same time as outsourceMu: the merged tick
	// takes it, drops it, and only then enters the outsource half.
	reconcileMu txguard.Mutex

	// reconcileStates: member id → reconcileState. Each access is one Load, Store
	// or Delete; a read-modify-write of one entry is serialised by the caller's
	// reconcileMu (staff) or outsourceMu (workers), never by this map.
	reconcileStates sync.Map
	reconcileCfg    reconcileConfig
	// noReconcile (--no-reconcile) skips the RECONCILE HALF of the cadence tick
	// and the producer's event-driven dispatch; not a server-wide gate (see
	// spec/lifecycle.md §4.1). Owner ruling T-941e: A SHADOW SERVER WITH THIS FLAG
	// SET STILL COMMANDS REAL WARDENS — the owner-triggered outsource-worker verbs,
	// a task terminate that dismisses its workers, and report_stopped reach
	// enqueueToWarden without consulting this field. Pressing stop on a shadow
	// cockpit kills a REAL session; this comment is the only warning there is.
	noReconcile bool
	// identitySweepAt is guarded by reconcileMu.
	identitySweepAt map[string]float64
	// receiptPending has its OWN mutex, never reconcileMu/outsourceMu: it is armed
	// from both producers and disarmed from the telemetry ingest goroutine.
	receiptMu      txguard.Mutex
	receiptPending map[string]pendingReceipt
	// robustStops is the robust-STOP ledger of both populations (stop_ledger.go).
	// robustStopMu is a leaf: never reconcileMu/outsourceMu, never held across a
	// call out.
	robustStopMu txguard.Mutex
	robustStops  map[string]robustStop
	// decidedStopParkLoggedAt: id → when an unlanded decider STOP (dispatchStop)
	// was last logged. Guarded by robustStopMu.
	decidedStopParkLoggedAt map[string]float64

	outsourceMu txguard.Mutex
	// noOutsource is read at the call site (runLifecycleTick) and in
	// outsourceTickNow, deliberately NOT inside runOutsourceTick: tests set it and
	// then drive the scheduler by hand, so a read inside the tick body would turn
	// them into silent no-ops.
	noOutsource bool
	// These three maps live under outsourceMu.
	workerSpawnAt     map[string]float64
	workerSpawnTarget map[string]string
	workerReclaimed   map[string]bool

	workerSpawnAttempts map[string]int

	workerMachinePref map[string]string
	// workerMachineBench: "<worker id>|<machine id>" → cooldown-until ts.
	workerMachineBench map[string]float64

	workerTakeoverBench map[string]takeoverBench

	workerTakeoverLiftedAt map[string]float64

	// offlineConfirmSince: member/worker id → start of its current offline run
	// (sessionConfirmedGone). A sync.Map because both ticks and the SSE connect
	// edge touch it under different locks or none.
	offlineConfirmSince sync.Map
	// wakeExpiryPublished: member/worker id → the waking_since whose expiry the
	// cockpit has been told of (publishWakeExpiry).
	wakeExpiryPublished sync.Map

	updateMu    txguard.Mutex
	updateCheck updateCheckState

	releaseSiteBase string

	releaseAnnounceRepo string
	releaseAPIBase      string
	// announceMu guards the release-announcement round and the three fields
	// after it, all in memory only: a restart starts them over.
	announceMu               txguard.Mutex
	releaseAnnouncePages     map[string]releaseAnnouncePage
	releaseAnnounceNotBefore time.Time
	// releaseAnnounceReadPair is the (running, Latest) pair of the last release
	// list read that finished.
	releaseAnnounceReadPair [2]string
	// releaseAnnounceLogf is a test seam; nil logs through log.Printf.
	releaseAnnounceLogf func(format string, args ...any)
	// releasePlatform is a test seam (zero in production → serverBinPlatform):
	// the platform whose release tarball an upgrade installs.
	releasePlatform binPlatform
	// releaseKeys sign the releases an upgrade may install. A field only so that
	// tests can sign their own; nil accepts none.
	releaseKeys shared.SignatureKeys

	upgradeMu txguard.Mutex

	upgradeExeOverride string
	// upgradeExecutable is a test seam (nil in production → os.Executable).
	upgradeExecutable func() (string, error)
	upgradeRestart    func(exePath string, env []string)
	autoUpdateGate    autoUpdateGate
	// stationShuttingDown: a peer cancellation and a station shutdown both
	// surface as request-context cancellation, so it must be set at the server
	// boundary BEFORE that context is cancelled.
	stationShuttingDown atomic.Bool
	stationCancel       func()
}

func (s *apiServer) health(w http.ResponseWriter) {
	writeJSON(w, http.StatusOK, healthDTO{Status: "ok"})
}

func (s *apiServer) HandleHealthHealthGet(w http.ResponseWriter, r *http.Request) {
	s.health(w)
}

func (s *apiServer) HandleHealthApiHealthGet(w http.ResponseWriter, r *http.Request) {
	s.health(w)
}

func (s *apiServer) HandleVersionApiVersionGet(w http.ResponseWriter, r *http.Request) {
	var gt *string
	if s.processTime != "" {
		t := s.processTime
		gt = &t
	}
	available, latest := s.updateStatus()
	// Read AFTER updateStatus: that call resets the cache on a channel flip, so
	// the stamp then describes the same state as the answer above.
	checkedOKAt := s.updateCheckedOKAt()
	writeJSON(w, http.StatusOK, versionDTO{
		Version: appVersion,
		GitSHA:  s.processSHA,
		GitTime: gt,
		// The agent-restart signal.
		CatalogHash:       s.catalogHash,
		UpdateAvailable:   available,
		LatestVersion:     latest,
		UpdateCheckedOKAt: checkedOKAt,
	})
}

func (s *apiServer) HandleProbeVersionVersionGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, probeVersionDTO{
		Version:     appVersion,
		SHA:         s.processSHA,
		CatalogHash: s.catalogHash,
	})
}

var _ ServerInterface = (*apiServer)(nil)

// applySettings moves the in-memory snapshot after its DB write committed. The
// caller holds settingsWriteMu.
func (s *apiServer) applySettings(apply func()) {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	apply()
}

func (s *apiServer) authPasswordHash() string {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.passwordHash
}

// authMFAOffered gates SET-UP only. Never consult it when deciding whether to
// VERIFY a code, so withdrawing the feature can never disarm a live factor.
func (s *apiServer) authMFAOffered() bool {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.mfaOffered
}

// 🔴 There is deliberately NO read-only accessor handing out the secret and the
// replay floor together: a read-then-write pair lets two concurrent logins with
// the SAME code both pass. Verify and spend live in one seam under settingsWriteMu,
// verifyAndSpendTOTP.
func (s *apiServer) authMFAEnrolled() bool {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.totpSecret != ""
}

func (s *apiServer) authPasswordChangedAt() int64 {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.passwordChangedAt
}

func (s *apiServer) ownerTokenTTLValue() int64 {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.ownerTokenTTL
}

func (s *apiServer) agentTokenTTLValue() int64 {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.agentTokenTTL
}

func (s *apiServer) wardenCredLifetimeValue() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	if s.wardenCredLifetimeSecs <= 0 {
		return wardenCredLifetimeSecsDefault
	}
	return s.wardenCredLifetimeSecs
}

// reconcileConfigLive: EVERY read of s.reconcileCfg goes through here.
// reconcileConfig is a VALUE copied when read, so a PATCH that wrote the field
// would leave already-copied configs quoting the old grace; and the cadence
// goroutine reads s.reconcileCfg with no lock, so writing it from a handler would
// be a data race.
func (s *apiServer) reconcileConfigLive() reconcileConfig {
	cfg := s.reconcileCfg
	s.settingsMu.RLock()
	grace := s.acceleratedGraceSecs
	s.settingsMu.RUnlock()
	if grace > 0 {
		cfg.RecycleGrace = float64(grace)
	}
	return cfg
}

func (s *apiServer) reassignHandoverTimeout() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.reassignHandoverTimeoutSecs
}

func (s *apiServer) runtimeLoginCheckInterval() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.runtimeLoginCheckIntervalSecs
}

func (s *apiServer) runtimeLoginRecheckInterval() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.runtimeLoginRecheckIntervalSecs
}

func (s *apiServer) diskUsageInterval() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.diskUsageIntervalSecs
}

func (s *apiServer) logKeepDaysSetting() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.logKeepDays
}

func (s *apiServer) outsourceParallelCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.outsourceMaxParallel
}

func (s *apiServer) taskDueSoonLeadMinutesSetting() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.taskDueSoonLeadMinutes
}

// One accessor per segment and no generic docCap(segment) on purpose: a
// parameter would let a call site pass the wrong segment and still compile.
func (s *apiServer) dutyCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsDuty
}

func (s *apiServer) insightCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsInsight
}

func (s *apiServer) manualSopCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsManualSop
}

// bootSequenceCap is ONE budget serving BOTH runtimes' documents.
func (s *apiServer) systemInteractionCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsSystemInteraction
}

func (s *apiServer) bootSequenceCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsBootSequence
}

func (s *apiServer) offboardCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.docCapCharsOffboard
}

// taskEventCap is deliberately a constant, not a setting, until the owner has
// seen that interface change (see taskEventCapCharsDefault).
func (s *apiServer) taskEventCap() int {
	return taskEventCapCharsDefault
}

func (s *apiServer) userLanguageCap() int {
	return userLanguageCapCharsDefault
}

func (s *apiServer) termGlossaryCap() int {
	return termGlossaryCapCharsDefault
}

// ⚠️ loreRoleCap IS THE MEMBER BUDGET (scopes collapsed to two, rc-a43100fd0486
// [0]); the name and its settings key stay because renaming a live key is the
// owner's call. It and loreManualCap are independent and NEVER ADDED.
func (s *apiServer) loreRoleCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.loreCapCharsRole
}

func (s *apiServer) loreManualCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.loreCapCharsManual
}

// loreTitleCap / loreBodyCap, unlike the doc caps, may be lowered: a stored
// entry over a lowered cap is left as it is, and only a write or an edit of that
// field is held to it.
func (s *apiServer) loreTitleCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.loreCapCharsTitle
}

func (s *apiServer) loreBodyCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.loreCapCharsBody
}

// chatBudget has exactly ONE caller, resumeSnapshotParts, which assembles the
// resume-summary faces and the size peek alike; a second call site is how they
// start disagreeing.
func (s *apiServer) chatBudget() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.chatBudgetChars
}

// stepNoteCap is the ONLY source of that number: both write faces measure
// against it and every read face reports it, so a second literal on either side
// is how they start disagreeing.
func (s *apiServer) stepNoteCap() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.stepNoteCapChars
}

func (s *apiServer) secretCardUnretrievedTTL() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.secretCardUnretrievedTTLSecs
}

func (s *apiServer) secretCardRetention() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.secretCardRetrievedRetentionSecs
}

func (s *apiServer) backupRetainSetting() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.backupRetain
}

func (s *apiServer) ownerNameSnapshot() string {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.ownerName
}

func (s *apiServer) displayThemeSnapshot() string {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.displayTheme
}

func (s *apiServer) displayLanguageSnapshot() string {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.displayLanguage
}

func (s *apiServer) displayWideSnapshot() bool {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.displayWide
}

func (s *apiServer) developerModeSnapshot() bool {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.developerMode
}

func (s *apiServer) displaySeasonalThemeSnapshot() bool {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.displaySeasonalTheme
}

func (s *apiServer) ctxHighConfig() SseContextHighConfig {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.ctxHigh
}

func (s *apiServer) codexNoticeRoundSetting() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.codexNoticeRound
}

func (s *apiServer) codexCompactionThresholdSetting() int {
	s.settingsMu.RLock()
	defer s.settingsMu.RUnlock()
	return s.codexCompactionThreshold
}

// claimHandoverNotice: true exactly once per agent SESSION (owner: 「只通知一次」,
// T-c382). The key is the gauge's boot_ts — the session anchor, restored from the
// member row when an SSE stream flaps — NOT the connection, or every reconnect
// would re-nudge.
//
// The map is a CACHE; member.handover_noticed_ts is the AUTHORITY: a station
// re-exec empties the map while agents reconnect with the same anchor, so a map
// miss falls through to the column.
func (s *apiServer) claimHandoverNotice(agentID string, record map[string]any) bool {
	bootTS, ok := gaugeBootTS(record)
	if !ok || bootTS <= 0 {
		return false
	}
	if s.cachedHandoverClaim(agentID) == bootTS {
		return false
	}
	if m, err := s.dal.GetMember(agentID); err == nil && m != nil {
		if m.HandoverNoticedTS == bootTS {
			s.rememberHandoverClaim(agentID, bootTS)
			return false
		}
	}
	// A failed read falls through to GRANTING the claim: a duplicate notice gets
	// reported, silence never does. Changing this to fail silent needs a ruling,
	// not a refactor.
	if !s.rememberHandoverClaim(agentID, bootTS) {
		return false
	}
	if err := s.dal.SetMemberHandoverNoticedTS(agentID, bootTS); err != nil {
		taskLog("handover notice %s: claim not persisted: %v", agentID, err)
	}
	return true
}

func (s *apiServer) cachedHandoverClaim(agentID string) float64 {
	if v, ok := s.handoverNoticed.Load(agentID); ok {
		return v.(float64)
	}
	return 0
}

// rememberHandoverClaim is true for exactly one of any number of concurrent
// callers claiming the same bootTS: the Swap that replaced something else.
func (s *apiServer) rememberHandoverClaim(agentID string, bootTS float64) bool {
	prev, loaded := s.handoverNoticed.Swap(agentID, bootTS)
	return !loaded || prev.(float64) != bootTS
}

// handoverNoticeSettled is called FIRST, before the signal is composed: once
// past its notice point an agent yields a signal on every quiet tick, and
// composing it cost 374µs vs 246ns guarded (measured, empty station). It reads
// the CACHE only, so it can only skip ticks claimHandoverNotice would refuse.
func (s *apiServer) handoverNoticeSettled(agentID string, record map[string]any) bool {
	bootTS, ok := gaugeBootTS(record)
	if !ok || bootTS <= 0 {
		return true
	}
	return s.cachedHandoverClaim(agentID) == bootTS
}
