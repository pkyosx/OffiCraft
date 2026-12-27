package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

func settingsTestLoadAuth(t *testing.T, d *DAL, cfg Config) (authSettings, []string, error) {
	t.Helper()
	var logs []string
	got, err := loadAuthSettings(d, cfg, func(msg string) { logs = append(logs, msg) })
	return got, logs, err
}

func TestCanonicalSuggestedReplies(t *testing.T) {
	t.Run("trims entries drops blank entries and preserves order", func(t *testing.T) {
		got, err := canonicalSuggestedReplies([]string{"  first  ", "", "\t第二\n", "   "})
		if err != nil {
			t.Fatalf("canonicalSuggestedReplies: %v", err)
		}
		want := []string{"first", "第二"}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("canonicalSuggestedReplies: got=%#v want=%#v", got, want)
		}
	})

	t.Run("an entry at the rune limit is accepted", func(t *testing.T) {
		input := []string{strings.Repeat("水", maxSuggestedReplyLen)}
		got, err := canonicalSuggestedReplies(input)
		if err != nil {
			t.Fatalf("canonicalSuggestedReplies: %v", err)
		}
		want := []string{strings.Repeat("水", maxSuggestedReplyLen)}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("boundary entry: got=%#v want=%#v", got, want)
		}
	})

	t.Run("an entry beyond the rune limit is refused", func(t *testing.T) {
		_, err := canonicalSuggestedReplies([]string{strings.Repeat("水", maxSuggestedReplyLen+1)})
		if err == nil {
			t.Fatal("an overlong entry must be refused")
		}
		if err.Error() != "must be at most 120 characters per entry" {
			t.Fatalf("overlong error: got=%q", err)
		}
	})

	t.Run("more than the list limit is refused", func(t *testing.T) {
		input := make([]string, maxSuggestedReplies+1)
		for i := range input {
			input[i] = fmt.Sprintf("reply-%d", i)
		}
		_, err := canonicalSuggestedReplies(input)
		if err == nil {
			t.Fatal("an over-cap list must be refused")
		}
		if err.Error() != "must be at most 20 entries" {
			t.Fatalf("over-cap error: got=%q", err)
		}
	})
}

func TestEncodeSuggestedReplies(t *testing.T) {
	t.Run("a nil list is stored as an empty JSON array", func(t *testing.T) {
		got := encodeSuggestedReplies(nil)
		if got != "[]" {
			t.Fatalf("encoded nil list: got=%q want=%q", got, "[]")
		}
	})

	t.Run("a canonical list is stored in order as one JSON value", func(t *testing.T) {
		got := encodeSuggestedReplies([]string{"收到", "next"})
		want := `["收到","next"]`
		if got != want {
			t.Fatalf("encoded list: got=%q want=%q", got, want)
		}
	})
}

func TestDecodeSuggestedReplies(t *testing.T) {
	t.Run("a stored JSON array is canonicalized on read", func(t *testing.T) {
		got, err := decodeSuggestedReplies(`["  first  ","", "第二"]`)
		if err != nil {
			t.Fatalf("decodeSuggestedReplies: %v", err)
		}
		want := []string{"first", "第二"}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decoded list: got=%#v want=%#v", got, want)
		}
	})

	t.Run("malformed stored JSON is refused", func(t *testing.T) {
		_, err := decodeSuggestedReplies("not-json")
		if err == nil {
			t.Fatal("malformed stored JSON must be refused")
		}
		if err.Error() != `must be a JSON array of strings: "not-json"` {
			t.Fatalf("malformed JSON error: got=%q", err)
		}
	})

	t.Run("an over-cap stored array is refused", func(t *testing.T) {
		row := "[" + strings.TrimSuffix(strings.Repeat(`"x",`, maxSuggestedReplies+1), ",") + "]"
		_, err := decodeSuggestedReplies(row)
		if err == nil {
			t.Fatal("an over-cap stored array must be refused")
		}
		if err.Error() != "must be at most 20 entries" {
			t.Fatalf("over-cap stored array error: got=%q", err)
		}
	})
}

func TestLoadAuthSettings(t *testing.T) {
	t.Run("a fresh install mints and persists a stable secret with shipped defaults", func(t *testing.T) {
		d := newAPITestDAL(t)
		got, logs, err := settingsTestLoadAuth(t, d, defaultConfig())
		if err != nil {
			t.Fatalf("loadAuthSettings: %v", err)
		}
		wantLogs := []string{"minted a fresh JWT signing secret into DB settings (new install)"}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("fresh install logs: got=%#v want=%#v", logs, wantLogs)
		}
		if len(got.secret) != 32 || got.passwordHash != "" {
			t.Fatalf("fresh snapshot has wrong credential state: secret=%d password=%q", len(got.secret), got.passwordHash)
		}
		stored, err := d.GetSetting(settingJWTSecret)
		if err != nil || stored == nil {
			t.Fatalf("fresh secret was not persisted: %v %v", stored, err)
		}
		decoded, err := base64.RawURLEncoding.DecodeString(*stored)
		if err != nil || !reflect.DeepEqual(decoded, got.secret) {
			t.Fatalf("persisted secret does not match the loaded secret: %q %v", *stored, err)
		}
		if got.ownerTokenTTL != defaultOwnerTokenTTL || got.agentTokenTTL != defaultAgentTokenTTL {
			t.Fatalf("fresh token TTLs are wrong: owner=%d agent=%d", got.ownerTokenTTL, got.agentTokenTTL)
		}
		if got.reassignHandoverTimeoutSecs != 1800 {
			t.Fatalf("fresh reassign handover timeout: want 1800, got %d", got.reassignHandoverTimeoutSecs)
		}
		if got.runtimeLoginCheckIntervalSecs != 300 {
			t.Fatalf("fresh runtime login check interval: want 300, got %d", got.runtimeLoginCheckIntervalSecs)
		}
		if got.runtimeLoginRecheckIntervalSecs != 30 {
			t.Fatalf("fresh runtime login recheck interval: want 30, got %d", got.runtimeLoginRecheckIntervalSecs)
		}
		if got.diskUsageIntervalSecs != 3600 {
			t.Fatalf("fresh disk usage interval: want 3600, got %d", got.diskUsageIntervalSecs)
		}
		if got.logKeepDays != 30 {
			t.Fatalf("fresh log keep days: want 30, got %d", got.logKeepDays)
		}
		if got.updaterCheckIntervalSecs != 300 {
			t.Fatalf("fresh update check interval: want 300, got %d", got.updaterCheckIntervalSecs)
		}
		if !got.updaterAnnounceFeatures {
			t.Fatal("fresh release announcements: want on (no row reads true), got off")
		}
		again, secondLogs, err := settingsTestLoadAuth(t, d, defaultConfig())
		if err != nil {
			t.Fatalf("second loadAuthSettings: %v", err)
		}
		if !reflect.DeepEqual(again, got) || len(secondLogs) != 0 {
			t.Fatalf("second load must reuse the persisted snapshot: got=%+v logs=%#v", again, secondLogs)
		}
	})

	t.Run("an existing password install imports the derived signing secret and stores only a hash", func(t *testing.T) {
		d := newAPITestDAL(t)
		cfg := defaultConfig()
		cfg.Auth.Password = "old-password"
		oldSecret := deriveSecretFromPassword(cfg.Auth.Password)
		oldToken, err := mintJWT("kip", "agent", 400*86400, oldSecret, 1700000000, "")
		if err != nil {
			t.Fatalf("mint pre-migration token: %v", err)
		}
		got, logs, err := settingsTestLoadAuth(t, d, cfg)
		if err != nil {
			t.Fatalf("loadAuthSettings: %v", err)
		}
		if !reflect.DeepEqual(got.secret, oldSecret) {
			t.Fatalf("migration did not preserve the password-derived signing secret")
		}
		wantLogs := []string{
			"migrated the password-derived JWT secret into DB settings (existing tokens stay valid)",
			"migrated oc.toml [auth].password into DB settings as an argon2id hash",
		}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("migration logs: got=%#v want=%#v", logs, wantLogs)
		}
		if _, err := verifyJWT(oldToken, got.secret, 1700000001); err != nil {
			t.Fatalf("pre-migration token no longer verifies: %v", err)
		}
		stored, err := d.GetSetting(settingPasswordHash)
		if err != nil || stored == nil || strings.Contains(*stored, cfg.Auth.Password) {
			t.Fatalf("password was not stored as a non-plaintext hash: %v %v", stored, err)
		}
		if !verifyPassword(cfg.Auth.Password, got.passwordHash) {
			t.Fatal("the migrated password hash does not verify the old password")
		}
		changed, err := d.GetSetting(settingPasswordChangedAt)
		if err != nil || changed != nil {
			t.Fatalf("migration must not stamp password_changed_at: %v %v", changed, err)
		}
	})

	t.Run("database credentials win over values still present in the config", func(t *testing.T) {
		d := newAPITestDAL(t)
		if err := d.PutSetting(settingJWTSecret, base64.RawURLEncoding.EncodeToString([]byte("db-secret"))); err != nil {
			t.Fatalf("PutSetting secret: %v", err)
		}
		dbHash, err := hashPassword("db-password")
		if err != nil {
			t.Fatalf("hash database password: %v", err)
		}
		if err := d.PutSetting(settingPasswordHash, dbHash); err != nil {
			t.Fatalf("PutSetting password hash: %v", err)
		}
		cfg := defaultConfig()
		cfg.Auth.Secret = "file-secret"
		cfg.Auth.Password = "file-password"
		got, logs, err := settingsTestLoadAuth(t, d, cfg)
		if err != nil {
			t.Fatalf("loadAuthSettings: %v", err)
		}
		if len(logs) != 0 {
			t.Fatalf("database credentials must not be migrated: %#v", logs)
		}
		if string(got.secret) != "db-secret" || !verifyPassword("db-password", got.passwordHash) || verifyPassword("file-password", got.passwordHash) {
			t.Fatalf("database credentials did not win: %+v", got)
		}
	})

	t.Run("stored successor TTLs context values and suggestion lists load independently", func(t *testing.T) {
		d := newAPITestDAL(t)
		for key, value := range map[string]string{
			settingOwnerTokenTTL:                   "7200",
			settingAgentTokenTTL:                   "1800",
			settingCtxNoticePct:                    "41",
			settingCtxHandoverPct:                  "66",
			settingCtxMinBootSecs:                  "12.5",
			settingCtxStaleGuard:                   "false",
			settingReassignHandoverTimeoutSecs:     "900",
			settingRuntimeLoginCheckIntervalSecs:   "45",
			settingRuntimeLoginRecheckIntervalSecs: "90",
			settingDiskUsageIntervalSecs:           "7200",
			settingLogKeepDays:                     "90",
			settingUpdaterCheckIntervalSecs:        "900",
			settingUpdaterAnnounceFeatures:         "false",
			settingSuggestedRepliesReplyCard:       ` ["first"] `,
			settingSuggestedRepliesTaskMessage:     `["second","third"]`,
		} {
			if err := d.PutSetting(key, value); err != nil {
				t.Fatalf("PutSetting(%q): %v", key, err)
			}
		}
		got, logs, err := settingsTestLoadAuth(t, d, defaultConfig())
		if err != nil {
			t.Fatalf("loadAuthSettings: %v", err)
		}
		wantLogs := []string{"minted a fresh JWT signing secret into DB settings (new install)"}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("stored-values logs: got=%#v want=%#v", logs, wantLogs)
		}
		if got.ownerTokenTTL != 7200 || got.agentTokenTTL != 1800 {
			t.Fatalf("successor TTLs did not load independently: %+v", got)
		}
		if got.reassignHandoverTimeoutSecs != 900 {
			t.Fatalf("reassign handover timeout did not load as stored: %d", got.reassignHandoverTimeoutSecs)
		}
		if got.runtimeLoginCheckIntervalSecs != 45 {
			t.Fatalf("runtime login check interval did not load as stored: %d", got.runtimeLoginCheckIntervalSecs)
		}
		if got.runtimeLoginRecheckIntervalSecs != 90 {
			t.Fatalf("runtime login recheck interval did not load as stored: %d", got.runtimeLoginRecheckIntervalSecs)
		}
		if got.diskUsageIntervalSecs != 7200 {
			t.Fatalf("disk usage interval did not load as stored: %d", got.diskUsageIntervalSecs)
		}
		if got.logKeepDays != 90 {
			t.Fatalf("log keep days did not load as stored: %d", got.logKeepDays)
		}
		if got.updaterCheckIntervalSecs != 900 {
			t.Fatalf("update check interval did not load as stored: %d", got.updaterCheckIntervalSecs)
		}
		if got.updaterAnnounceFeatures {
			t.Fatal("release announcements turned off did not load as stored")
		}
		wantCtx := SseContextHighConfig{NoticePct: 41, HandoverPct: 66, MinBootSecs: 12.5, StaleGuard: false}
		if got.ctxHigh != wantCtx {
			t.Fatalf("context settings did not load as stored: %+v", got.ctxHigh)
		}
		if !reflect.DeepEqual(got.suggestedRepliesReplyCard, []string{"first"}) || !reflect.DeepEqual(got.suggestedRepliesTaskMessage, []string{"second", "third"}) {
			t.Fatalf("suggested reply lists did not load independently: reply=%#v task=%#v", got.suggestedRepliesReplyCard, got.suggestedRepliesTaskMessage)
		}
	})

	t.Run("boot reads a backup interval padded with whitespace as the live reader does", func(t *testing.T) {
		d := newAPITestDAL(t)
		if err := d.PutSetting(settingBackupIntervalSecs, " 21600 "); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		got, _, err := settingsTestLoadAuth(t, d, defaultConfig())
		if err != nil {
			t.Fatalf("boot refused a padded backup interval: %v", err)
		}
		if got.backupIntervalSecs != 21600 {
			t.Fatalf("backup interval = %d, want 21600", got.backupIntervalSecs)
		}
	})

	t.Run("a value rejected by the write face stops the boot loader", func(t *testing.T) {
		cases := []struct {
			name  string
			key   string
			value string
			want  string
		}{
			{name: "invalid signing secret", key: settingJWTSecret, value: "!", want: "settings auth.jwt_secret: not valid base64url: illegal base64 data at input byte 0"},
			{name: "invalid owner token TTL", key: settingOwnerTokenTTL, value: "not-a-number", want: `settings auth.owner_token_ttl: not a positive integer: "not-a-number"`},
			{name: "reassign handover timeout below range", key: settingReassignHandoverTimeoutSecs, value: "59", want: `settings task.reassign_handover_timeout_secs: must be between 60 and 86400 seconds: "59"`},
			{name: "reassign handover timeout above range", key: settingReassignHandoverTimeoutSecs, value: "86401", want: `settings task.reassign_handover_timeout_secs: must be between 60 and 86400 seconds: "86401"`},
			{name: "runtime login check interval below range", key: settingRuntimeLoginCheckIntervalSecs, value: "29", want: `settings runtime.login_check_interval_secs: must be between 30 and 3600 seconds: "29"`},
			{name: "runtime login check interval above range", key: settingRuntimeLoginCheckIntervalSecs, value: "3601", want: `settings runtime.login_check_interval_secs: must be between 30 and 3600 seconds: "3601"`},
			{name: "runtime login recheck interval below range", key: settingRuntimeLoginRecheckIntervalSecs, value: "29", want: `settings runtime.login_recheck_interval_secs: must be between 30 and 3600 seconds: "29"`},
			{name: "runtime login recheck interval above range", key: settingRuntimeLoginRecheckIntervalSecs, value: "3601", want: `settings runtime.login_recheck_interval_secs: must be between 30 and 3600 seconds: "3601"`},
			{name: "disk usage interval below range", key: settingDiskUsageIntervalSecs, value: "599", want: `settings monitoring.disk_usage_interval_secs: must be between 600 and 86400 seconds: "599"`},
			{name: "disk usage interval above range", key: settingDiskUsageIntervalSecs, value: "86401", want: `settings monitoring.disk_usage_interval_secs: must be between 600 and 86400 seconds: "86401"`},
			{name: "disk usage interval not a number", key: settingDiskUsageIntervalSecs, value: "hourly", want: `settings monitoring.disk_usage_interval_secs: must be between 600 and 86400 seconds: "hourly"`},
			{name: "log keep days below range", key: settingLogKeepDays, value: "0", want: `settings monitoring.log_keep_days: must be between 1 and 365 days: "0"`},
			{name: "log keep days above range", key: settingLogKeepDays, value: "366", want: `settings monitoring.log_keep_days: must be between 1 and 365 days: "366"`},
			{name: "backup interval below range", key: settingBackupIntervalSecs, value: "3599", want: `settings backup.interval_secs: must be between 3600 and 604800 seconds (1 hour to 7 days): "3599"`},
			{name: "backup interval above range", key: settingBackupIntervalSecs, value: "604801", want: `settings backup.interval_secs: must be between 3600 and 604800 seconds (1 hour to 7 days): "604801"`},
			{name: "update check interval below range", key: settingUpdaterCheckIntervalSecs, value: "59", want: `settings updater.check_interval_secs: must be between 60 and 3600 seconds: "59"`},
			{name: "update check interval above range", key: settingUpdaterCheckIntervalSecs, value: "3601", want: `settings updater.check_interval_secs: must be between 60 and 3600 seconds: "3601"`},
			{name: "update check interval not a number", key: settingUpdaterCheckIntervalSecs, value: "often", want: `settings updater.check_interval_secs: must be between 60 and 3600 seconds: "often"`},
			{name: "release announcements not a bool", key: settingUpdaterAnnounceFeatures, value: "sometimes", want: `settings updater.announce_features: not a bool: "sometimes"`},
			{name: "invalid suggested reply JSON", key: settingSuggestedRepliesTaskMessage, value: "not-json", want: `settings suggested_replies.task_message: must be a JSON array of strings: "not-json"`},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				d := newAPITestDAL(t)
				if err := d.PutSetting(tc.key, tc.value); err != nil {
					t.Fatalf("PutSetting(%q): %v", tc.key, err)
				}
				_, _, err := settingsTestLoadAuth(t, d, defaultConfig())
				if err == nil {
					t.Fatal("corrupt persisted setting must stop boot")
				}
				if err.Error() != tc.want {
					t.Fatalf("corrupt setting error: got=%q want=%q", err, tc.want)
				}
			})
		}
	})
}

func TestMigrateCtxOverrides(t *testing.T) {
	t.Run("explicit file knobs fill missing rows while existing rows win", func(t *testing.T) {
		d := newAPITestDAL(t)
		if err := d.PutSetting(settingCtxHandoverPct, "70"); err != nil {
			t.Fatalf("PutSetting existing handover: %v", err)
		}
		cfg := defaultConfig()
		cfg.SseContextHigh = SseContextHighConfig{NoticePct: 45, HandoverPct: 60, MinBootSecs: 12.5, StaleGuard: false}
		cfg.SseContextHighSet = SseContextHighSet{NoticePct: true, HandoverPct: true, MinBootSecs: true, StaleGuard: true}
		var logs []string
		if err := migrateCtxOverrides(d, cfg, func(msg string) { logs = append(logs, msg) }); err != nil {
			t.Fatalf("migrateCtxOverrides: %v", err)
		}
		wantLogs := []string{"migrated oc.toml [sse_context_high] overrides into DB settings (ctx.*)"}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("migration logs: got=%#v want=%#v", logs, wantLogs)
		}
		for key, want := range map[string]string{
			settingCtxNoticePct:   "45",
			settingCtxHandoverPct: "70",
			settingCtxMinBootSecs: "12.5",
			settingCtxStaleGuard:  "false",
		} {
			got, err := d.GetSetting(key)
			if err != nil || got == nil || *got != want {
				t.Fatalf("GetSetting(%q): want %q, got %v (err=%v)", key, want, got, err)
			}
		}
		var secondLogs []string
		if err := migrateCtxOverrides(d, cfg, func(msg string) { secondLogs = append(secondLogs, msg) }); err != nil {
			t.Fatalf("second migrateCtxOverrides: %v", err)
		}
		if len(secondLogs) != 0 {
			t.Fatalf("a second migration must be silent: %#v", secondLogs)
		}
	})

	t.Run("knobs absent from the file do not create database rows", func(t *testing.T) {
		d := newAPITestDAL(t)
		var logs []string
		if err := migrateCtxOverrides(d, defaultConfig(), func(msg string) { logs = append(logs, msg) }); err != nil {
			t.Fatalf("migrateCtxOverrides: %v", err)
		}
		if len(logs) != 0 {
			t.Fatalf("an empty file migration must not log: %#v", logs)
		}
		for _, key := range []string{settingCtxNoticePct, settingCtxHandoverPct, settingCtxMinBootSecs, settingCtxStaleGuard} {
			got, err := d.GetSetting(key)
			if err != nil || got != nil {
				t.Fatalf("GetSetting(%q): absent file knob must stay absent, got %v (err=%v)", key, got, err)
			}
		}
	})
}

func TestEnsureFirstRunClaimToken(t *testing.T) {
	t.Run("an unset password mints one stored token and reuses it", func(t *testing.T) {
		d := newAPITestDAL(t)
		var logs []string
		first, err := ensureFirstRunClaimToken(d, false, func(msg string) { logs = append(logs, msg) })
		if err != nil {
			t.Fatalf("first ensureFirstRunClaimToken: %v", err)
		}
		wantLogs := []string{"minted a first-run claim token (no password set yet)"}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("first claim token logs: got=%#v want=%#v", logs, wantLogs)
		}
		raw, err := base64.RawURLEncoding.DecodeString(first)
		if err != nil || len(raw) != 32 {
			t.Fatalf("first-run token is not a 32-byte raw-base64url value: %q %v", first, err)
		}
		stored, err := d.GetSetting(settingClaimToken)
		if err != nil || stored == nil || *stored != first {
			t.Fatalf("minted token was not stored: %v %v", stored, err)
		}
		var secondLogs []string
		again, err := ensureFirstRunClaimToken(d, false, func(msg string) { secondLogs = append(secondLogs, msg) })
		if err != nil || again != first || len(secondLogs) != 0 {
			t.Fatalf("existing token was not reused silently: %q %q %#v", first, again, secondLogs)
		}
	})

	t.Run("a password-set server deletes a residual token and returns no token", func(t *testing.T) {
		d := newAPITestDAL(t)
		if err := d.PutSetting(settingClaimToken, "residual-claim-token"); err != nil {
			t.Fatalf("PutSetting claim token: %v", err)
		}
		var logs []string
		got, err := ensureFirstRunClaimToken(d, true, func(msg string) { logs = append(logs, msg) })
		if err != nil {
			t.Fatalf("ensureFirstRunClaimToken: %v", err)
		}
		wantLogs := []string{"deleted a residual first-run claim token (password already set)"}
		if !reflect.DeepEqual(logs, wantLogs) {
			t.Fatalf("password-set claim token logs: got=%#v want=%#v", logs, wantLogs)
		}
		if got != "" {
			t.Fatalf("password-set state returned a claim token: %q", got)
		}
		stored, err := d.GetSetting(settingClaimToken)
		if err != nil || stored != nil {
			t.Fatalf("residual token was not deleted: %v %v", stored, err)
		}
	})
}

func TestOpenAuthDAL(t *testing.T) {
	t.Run("a sqlite DSN opens a store at the current schema and its close function is safe twice", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "auth.db")
		db, err := openMigratedSQLite(t, dbPath)
		if err != nil {
			t.Fatalf("create the station database: %v", err)
		}
		db.Close()
		env := envOf(map[string]string{
			envConfigPath:  filepath.Join(dir, "absent.toml"),
			envDatabaseURL: "sqlite:///" + dbPath,
		})
		var out strings.Builder
		d, auth, done, rc := openAuthDAL("settings-test", env, &out)
		if rc != 0 || d == nil {
			t.Fatalf("openAuthDAL: rc=%d d=%v output=%s", rc, d, out.String())
		}
		dsn := "sqlite:///" + dbPath
		wantOutput := fmt.Sprintf(
			"[ocserverd] settings-test: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] settings-test: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] settings-test: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] settings-test: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n",
			filepath.Join(dir, "absent.toml"), dbPath, dsn,
		)
		if out.String() != wantOutput {
			t.Fatalf("openAuthDAL output: got=%q want=%q", out.String(), wantOutput)
		}
		if len(auth.secret) != 32 {
			t.Fatalf("opened auth snapshot has no fresh signing secret: %d", len(auth.secret))
		}
		if got, err := d.GetSetting(settingJWTSecret); err != nil || got == nil {
			t.Fatalf("opened DB has no signing secret: %v %v", got, err)
		}
		done()
		done()
	})

	t.Run("a non-sqlite DSN is refused before a store is opened", func(t *testing.T) {
		dir := t.TempDir()
		configPath := filepath.Join(dir, "absent.toml")
		env := envOf(map[string]string{
			envConfigPath:  configPath,
			envDatabaseURL: "postgres://example/officraft",
		})
		var out strings.Builder
		d, _, done, rc := openAuthDAL("settings-test", env, &out)
		done()
		dsn := "postgres://example/officraft"
		wantOutput := fmt.Sprintf(
			"[ocserverd] settings-test: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] settings-test: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] settings-test: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] settings-test: database    = %s (not a sqlite DSN — no local file), from $OC_DATABASE_URL\n"+
				"[ocserverd] FATAL: settings-test supports sqlite DSNs only for now (got %q)\n",
			configPath, dsn, dsn,
		)
		if rc != 1 || d != nil || out.String() != wantOutput {
			t.Fatalf("non-sqlite resolution was not refused: rc=%d d=%v output=%s", rc, d, out.String())
		}
	})

	t.Run("a malformed config is reported without opening a database", func(t *testing.T) {
		dir := t.TempDir()
		cfgPath := filepath.Join(dir, "oc.toml")
		if err := os.WriteFile(cfgPath, []byte("[unknown]\nvalue = 1\n"), 0o600); err != nil {
			t.Fatalf("write malformed config: %v", err)
		}
		env := envOf(map[string]string{envConfigPath: cfgPath, envDatabaseURL: "sqlite:///" + filepath.Join(dir, "never.db")})
		var out strings.Builder
		d, _, done, rc := openAuthDAL("settings-test", env, &out)
		done()
		wantOutput := fmt.Sprintf(
			"[ocserverd] FATAL: parse %s: unknown setting(s): unknown, unknown.value; only [extensions] may contain extension-owned settings\n",
			cfgPath,
		)
		if rc != 1 || d != nil || out.String() != wantOutput {
			t.Fatalf("malformed config was not refused: rc=%d d=%v output=%s", rc, d, out.String())
		}
	})
}

func TestAdminCommandsNeedACurrentSchema(t *testing.T) {
	commands := [][]string{
		{"set-password"},
		{"mfa-disable"},
		{"passkey-reset"},
		{"claim-token"},
		{"login-link", "enable"},
		{"login-link", "disable"},
		{"login-link"},
		{"channel-enforce"},
		{"channel-enforce", "on"},
		{"channel-enforce", "off"},
		{"channel-browser-reset"},
		{"channel-browser-reset", "--all"},
		{"attachments-reset"},
	}
	oldPath := filepath.Join(t.TempDir(), "old.db")
	oldDB, err := openSQLite(oldPath)
	if err != nil {
		t.Fatalf("open the old database: %v", err)
	}
	goose.SetBaseFS(embeddedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatalf("goose dialect: %v", err)
	}
	if err := goose.UpTo(oldDB, "migrations", 138); err != nil {
		t.Fatalf("goose up to 138: %v", err)
	}
	if err := oldDB.Close(); err != nil {
		t.Fatalf("close the old database: %v", err)
	}
	oldImage, err := os.ReadFile(oldPath)
	if err != nil {
		t.Fatalf("read the old database: %v", err)
	}

	// refuse runs every command against a data folder holding image (nil: no
	// database, and no folder either) and wants the refusal and an unchanged disk.
	refuse := func(t *testing.T, image []byte, reason string) {
		t.Helper()
		for _, args := range commands {
			t.Run(strings.Join(args, " "), func(t *testing.T) {
				dir := t.TempDir()
				dataDir := filepath.Join(dir, "data")
				dbPath := filepath.Join(dataDir, "officraft.db")
				if image != nil {
					if err := os.Mkdir(dataDir, 0o755); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(dbPath, image, 0o600); err != nil {
						t.Fatal(err)
					}
				}
				configPath := filepath.Join(dir, "absent.toml")
				dsn := "sqlite:///" + dbPath
				var out strings.Builder

				rc := realMain(args, envOf(map[string]string{
					envConfigPath: configPath, envDatabaseURL: dsn, envNewPassword: "new-password",
				}), &out)

				name := args[0]
				want := fmt.Sprintf(
					"[ocserverd] %[1]s: station     = not a station folder of this account — see the database below\n"+
						"[ocserverd] %[1]s: config file = none (looked at %[2]s, from $OC_CONFIG)\n"+
						"[ocserverd] %[1]s: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
						"[ocserverd] %[1]s: database    = %[3]s (DSN %[4]s), from $OC_DATABASE_URL\n"+
						"[ocserverd] FATAL: %[1]s: "+reason+"\n"+
						"[ocserverd] %[1]s: nothing was changed. Start the server first (it creates or upgrades its database when it starts), then run this command again\n",
					name, configPath, dbPath, dsn)
				if rc != 1 || out.String() != want {
					t.Fatalf("rc %d, want 1; output:\n got %q\nwant %q", rc, out.String(), want)
				}
				if image == nil {
					if _, err := os.Stat(dataDir); !os.IsNotExist(err) {
						t.Fatalf("the refusal created the data folder: %v", err)
					}
					return
				}
				entries, err := os.ReadDir(dataDir)
				if err != nil || len(entries) != 1 {
					t.Fatalf("data folder: want only the database, got %v (err=%v)", entries, err)
				}
				after, err := os.ReadFile(dbPath)
				if err != nil || !bytes.Equal(after, image) {
					t.Fatalf("the refusal changed the database: %d bytes before, %d after (err=%v)", len(image), len(after), err)
				}
			})
		}
	}

	t.Run("without a database", func(t *testing.T) {
		refuse(t, nil, "there is no database at %[3]s yet")
	})
	t.Run("on an empty database file", func(t *testing.T) {
		refuse(t, []byte{}, "cannot read the schema version of the database at %[3]s: SQL logic error: no such table: goose_db_version (1)")
	})
	t.Run("on a database one migration behind", func(t *testing.T) {
		refuse(t, oldImage, "the database at %[3]s has an older schema than this ocserverd")
	})
}

func TestCmdSetPassword(t *testing.T) {
	t.Run("missing password is a usage error and a valid password is stored without echoing it", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "set-password.db")
		configPath := filepath.Join(dir, "absent.toml")
		dsn := "sqlite:///" + dbPath
		realDir, err := filepath.EvalSymlinks(dir)
		if err != nil {
			t.Fatal(err)
		}
		noJoinRecord := "[ocserverd] set-password: before a new browser can join the encrypted channel with this password, sign in with it once in a browser that has already joined " +
			"(or with enforce mode off): the join record could not be made here: lstat " + filepath.Join(realDir, "channel-identity.key") + ": no such file or directory\n"
		env := func(password string) func(string) string {
			return envOf(map[string]string{
				envConfigPath:  configPath,
				envDatabaseURL: dsn,
				envNewPassword: password,
			})
		}
		var missing strings.Builder
		if rc := cmdSetPassword(env(""), &missing); rc != 2 {
			t.Fatalf("missing password: want rc 2, got %d", rc)
		}
		wantMissing := "[ocserverd] set-password: OC_NEW_PASSWORD must carry the new password (env, not argv — argv leaks via ps)\n"
		if missing.String() != wantMissing {
			t.Fatalf("missing-password output: got=%q want=%q", missing.String(), wantMissing)
		}
		if _, err := os.Stat(dbPath); !os.IsNotExist(err) {
			t.Fatalf("missing password opened a database: stat err=%v", err)
		}
		db, err := openMigratedSQLite(t, dbPath)
		if err != nil {
			t.Fatalf("create the station database: %v", err)
		}
		db.Close()

		var first strings.Builder
		if rc := cmdSetPassword(env("first-password"), &first); rc != 0 {
			t.Fatalf("first password: want rc 0, got %d output=%s", rc, first.String())
		}
		wantFirst := fmt.Sprintf(
			"[ocserverd] set-password: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] set-password: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] set-password: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] set-password: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n"+"[ocserverd] set-password: owner password hash stored in DB settings (takes effect at the next serve start)\n",
			configPath, dbPath, dsn,
		) + noJoinRecord
		if first.String() != wantFirst {
			t.Fatalf("first set-password output: got=%q want=%q", first.String(), wantFirst)
		}
		if strings.Contains(first.String(), "first-password") {
			t.Fatal("the password was echoed")
		}
		readHash := func() string {
			t.Helper()
			db, err := openSQLite(dbPath)
			if err != nil {
				t.Fatalf("open password DB: %v", err)
			}
			defer db.Close()
			got, err := NewDAL(db).GetSetting(settingPasswordHash)
			if err != nil || got == nil {
				t.Fatalf("password hash is missing: %v %v", got, err)
			}
			return *got
		}
		if !verifyPassword("first-password", readHash()) {
			t.Fatal("the first password hash does not verify")
		}

		var second strings.Builder
		if rc := cmdSetPassword(env("second-password"), &second); rc != 0 {
			t.Fatalf("replacement password: want rc 0, got %d output=%s", rc, second.String())
		}
		wantSecond := fmt.Sprintf(
			"[ocserverd] set-password: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] set-password: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] set-password: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] set-password: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] set-password: owner password hash stored in DB settings (takes effect at the next serve start)\n",
			configPath, dbPath, dsn,
		) + noJoinRecord
		if second.String() != wantSecond {
			t.Fatalf("replacement set-password output: got=%q want=%q", second.String(), wantSecond)
		}
		if strings.Contains(second.String(), "second-password") || verifyPassword("first-password", readHash()) || !verifyPassword("second-password", readHash()) {
			t.Fatal("password replacement did not replace the stored credential without echoing it")
		}
	})
}

func TestCmdMFADisable(t *testing.T) {
	t.Run("clears active pending and replay-floor MFA settings while retaining other settings", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "mfa-disable.db")
		db, err := openMigratedSQLite(t, dbPath)
		if err != nil {
			t.Fatalf("open DB: %v", err)
		}
		d := NewDAL(db)
		secret, err := newTOTPSecret()
		if err != nil {
			db.Close()
			t.Fatalf("new TOTP secret: %v", err)
		}
		for key, value := range map[string]string{
			settingTOTPSecret:        secret,
			settingTOTPPendingSecret: "pending-secret",
			settingTOTPLastStep:      "123",
			settingOwnerName:         "kept",
		} {
			if err := d.PutSetting(key, value); err != nil {
				db.Close()
				t.Fatalf("PutSetting(%q): %v", key, err)
			}
		}
		db.Close()
		configPath := filepath.Join(dir, "absent.toml")
		dsn := "sqlite:///" + dbPath
		env := envOf(map[string]string{
			envConfigPath:  configPath,
			envDatabaseURL: dsn,
		})
		var out strings.Builder
		if rc := cmdMFADisable(env, &out); rc != 0 {
			t.Fatalf("cmdMFADisable: want rc 0, got %d output=%s", rc, out.String())
		}
		wantOutput := fmt.Sprintf(
			"[ocserverd] mfa-disable: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] mfa-disable: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] mfa-disable: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] mfa-disable: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n"+"[ocserverd] mfa-disable: the owner's second factor is cleared (takes effect at the next serve start)\n",
			configPath, dbPath, dsn,
		)
		if out.String() != wantOutput {
			t.Fatalf("mfa-disable output: got=%q want=%q", out.String(), wantOutput)
		}
		check := func() {
			t.Helper()
			readDB, err := openSQLite(dbPath)
			if err != nil {
				t.Fatalf("reopen DB: %v", err)
			}
			defer readDB.Close()
			read := NewDAL(readDB)
			for _, key := range []string{settingTOTPSecret, settingTOTPPendingSecret, settingTOTPLastStep} {
				got, err := read.GetSetting(key)
				if err != nil || got != nil {
					t.Fatalf("GetSetting(%q): want nil, got %v (err=%v)", key, got, err)
				}
			}
			kept, err := read.GetSetting(settingOwnerName)
			if err != nil || kept == nil || *kept != "kept" {
				t.Fatalf("unrelated setting was changed: %v %v", kept, err)
			}
		}
		check()
		var again strings.Builder
		if rc := cmdMFADisable(env, &again); rc != 0 {
			t.Fatalf("second cmdMFADisable: want rc 0, got %d output=%s", rc, again.String())
		}
		wantAgain := fmt.Sprintf(
			"[ocserverd] mfa-disable: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] mfa-disable: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] mfa-disable: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] mfa-disable: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] mfa-disable: the owner's second factor is cleared (takes effect at the next serve start)\n",
			configPath, dbPath, dsn,
		)
		if again.String() != wantAgain {
			t.Fatalf("second mfa-disable output: got=%q want=%q", again.String(), wantAgain)
		}
		check()
	})
}

func TestCmdPasskeyReset(t *testing.T) {
	t.Run("clears every passkey and the user handle so a running server refuses them at once", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "passkey-reset.db")
		api, h, d, owner := newAPITestServerOn(t, newAPITestDALAt(t, dbPath))
		env := passkeyTestEnv{api: api, h: h, d: d, owner: owner}
		local := newSoftPasskey(t, "reset-local")
		remote := newSoftPasskey(t, "reset-remote")
		passkeyTestRegister(t, env, passkeyTestHost, passkeyTestOrigin, local)
		passkeyTestRegister(t, env, passkeyTestDomain, passkeyTestDomainOrigin, remote)
		if err := d.PutSetting(settingOwnerName, "kept"); err != nil {
			t.Fatalf("PutSetting: %v", err)
		}
		configPath := filepath.Join(dir, "absent.toml")
		dsn := "sqlite:///" + dbPath
		cliEnv := envOf(map[string]string{
			envConfigPath:  configPath,
			envDatabaseURL: dsn,
		})
		announce := fmt.Sprintf(
			"[ocserverd] passkey-reset: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] passkey-reset: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] passkey-reset: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] passkey-reset: database    = %s (DSN %s), from $OC_DATABASE_URL\n",
			configPath, dbPath, dsn,
		)

		var out strings.Builder
		if rc := cmdPasskeyReset(cliEnv, &out); rc != 0 {
			t.Fatalf("cmdPasskeyReset: want rc 0, got %d output=%s", rc, out.String())
		}
		if want := announce + "[ocserverd] passkey-reset: 2 passkey(s) cleared (effective immediately)\n"; out.String() != want {
			t.Fatalf("passkey-reset output: got=%q want=%q", out.String(), want)
		}

		status, data := passkeyTestSignIn(t, env, passkeyTestHost, passkeyTestOrigin, local)
		passkeyTestWantRefused(t, status, data)
		status, data = passkeyTestSignIn(t, env, passkeyTestDomain, passkeyTestDomainOrigin, remote)
		passkeyTestWantRefused(t, status, data)
		status, data = apiJSONAt(t, h, "GET", "/api/auth/passkeys", passkeyTestHost, owner, "")
		if status != 200 {
			t.Fatalf("list: want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"passkeys": []any{}})
		if handle, err := d.GetSetting(settingPasskeyUserHandle); err != nil || handle != nil {
			t.Fatalf("user handle: want cleared, got %v (err=%v)", handle, err)
		}
		if kept, err := d.GetSetting(settingOwnerName); err != nil || kept == nil || *kept != "kept" {
			t.Fatalf("unrelated setting was changed: %v %v", kept, err)
		}

		var again strings.Builder
		if rc := cmdPasskeyReset(cliEnv, &again); rc != 0 {
			t.Fatalf("second cmdPasskeyReset: want rc 0, got %d output=%s", rc, again.String())
		}
		if want := announce + "[ocserverd] passkey-reset: 0 passkey(s) cleared (effective immediately)\n"; again.String() != want {
			t.Fatalf("second passkey-reset output: got=%q want=%q", again.String(), want)
		}
	})
}

func TestCmdClaimToken(t *testing.T) {
	t.Run("prints and persists the first-run token then returns no token after a password is set", func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "claim-token.db")
		db, err := openMigratedSQLite(t, dbPath)
		if err != nil {
			t.Fatalf("create the station database: %v", err)
		}
		db.Close()
		configPath := filepath.Join(dir, "absent.toml")
		dsn := "sqlite:///" + dbPath
		env := envOf(map[string]string{
			envConfigPath:  configPath,
			envDatabaseURL: dsn,
		})
		lastLine := func(s string) string {
			lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
			return lines[len(lines)-1]
		}
		var first strings.Builder
		if rc := cmdClaimToken(env, &first); rc != 0 {
			t.Fatalf("first claim-token: want rc 0, got %d output=%s", rc, first.String())
		}
		token := lastLine(first.String())
		raw, err := base64.RawURLEncoding.DecodeString(token)
		if err != nil || len(raw) != 32 || strings.HasPrefix(token, "[ocserverd]") {
			t.Fatalf("last output line is not a bare 32-byte claim token: %q %v", token, err)
		}
		wantFirst := fmt.Sprintf(
			"[ocserverd] claim-token: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] claim-token: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] claim-token: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] claim-token: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] settings: minted a fresh JWT signing secret into DB settings (new install)\n"+"[ocserverd] settings: minted a first-run claim token (no password set yet)\n"+
				"%s\n",
			configPath, dbPath, dsn, token,
		)
		if first.String() != wantFirst {
			t.Fatalf("first claim-token output: got=%q want=%q", first.String(), wantFirst)
		}
		readDB, err := openSQLite(dbPath)
		if err != nil {
			t.Fatalf("open claim DB: %v", err)
		}
		stored, err := NewDAL(readDB).GetSetting(settingClaimToken)
		readDB.Close()
		if err != nil || stored == nil || *stored != token {
			t.Fatalf("printed claim token was not persisted: %v %v", stored, err)
		}

		var second strings.Builder
		if rc := cmdClaimToken(env, &second); rc != 0 {
			t.Fatalf("second claim-token: want rc 0, got %d output=%s", rc, second.String())
		}
		wantSecond := fmt.Sprintf(
			"[ocserverd] claim-token: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] claim-token: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] claim-token: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] claim-token: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"%s\n",
			configPath, dbPath, dsn, token,
		)
		if second.String() != wantSecond {
			t.Fatalf("second claim-token output: got=%q want=%q", second.String(), wantSecond)
		}

		envWithPassword := envOf(map[string]string{
			envConfigPath:  filepath.Join(dir, "absent.toml"),
			envDatabaseURL: "sqlite:///" + dbPath,
			envNewPassword: "owner-password",
		})
		var setOut strings.Builder
		if rc := cmdSetPassword(envWithPassword, &setOut); rc != 0 {
			t.Fatalf("set password before claim: want rc 0, got %d output=%s", rc, setOut.String())
		}
		realDir, err := filepath.EvalSymlinks(dir)
		if err != nil {
			t.Fatal(err)
		}
		wantSet := fmt.Sprintf(
			"[ocserverd] set-password: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] set-password: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] set-password: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] set-password: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] set-password: owner password hash stored in DB settings (takes effect at the next serve start)\n"+
				"[ocserverd] set-password: before a new browser can join the encrypted channel with this password, sign in with it once in a browser that has already joined "+
				"(or with enforce mode off): the join record could not be made here: lstat %s: no such file or directory\n",
			configPath, dbPath, dsn, filepath.Join(realDir, "channel-identity.key"),
		)
		if setOut.String() != wantSet {
			t.Fatalf("set-password output before claim: got=%q want=%q", setOut.String(), wantSet)
		}
		var after strings.Builder
		if rc := cmdClaimToken(env, &after); rc != 3 {
			t.Fatalf("claim-token after password: want rc 3, got %d output=%s", rc, after.String())
		}
		wantAfter := fmt.Sprintf(
			"[ocserverd] claim-token: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] claim-token: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] claim-token: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] claim-token: database    = %s (DSN %s), from $OC_DATABASE_URL\n"+
				"[ocserverd] settings: deleted a residual first-run claim token (password already set)\n"+
				"[ocserverd] claim-token: a password is already set — no claim token exists\n",
			configPath, dbPath, dsn,
		)
		if after.String() != wantAfter {
			t.Fatalf("password-set claim-token output: got=%q want=%q", after.String(), wantAfter)
		}
		if strings.Contains(after.String(), token) || lastLine(after.String()) == token {
			t.Fatal("claim-token was revealed after a password was set")
		}
		readDB, err = openSQLite(dbPath)
		if err != nil {
			t.Fatalf("reopen claim DB: %v", err)
		}
		residual, err := NewDAL(readDB).GetSetting(settingClaimToken)
		readDB.Close()
		if err != nil || residual != nil {
			t.Fatalf("residual claim token was not deleted: %v %v", residual, err)
		}
	})
}

func TestCmdLoginLink(t *testing.T) {
	// A serving station and the subcommand share one database file, and the
	// station is started BEFORE the subcommand runs: it must follow the CLI
	// without a restart.
	type station struct {
		env                     func(string) string
		h                       http.Handler
		d                       *DAL
		configPath, dbPath, dsn string
	}
	newStation := func(t *testing.T) station {
		t.Helper()
		dir := t.TempDir()
		st := station{configPath: filepath.Join(dir, "absent.toml"), dbPath: filepath.Join(dir, "station.db")}
		st.dsn = "sqlite:///" + st.dbPath
		_, st.h, st.d, _ = newAPITestServerOn(t, newAPITestDALAt(t, st.dbPath))
		st.env = envOf(map[string]string{envConfigPath: st.configPath, envDatabaseURL: st.dsn})
		return st
	}
	linkCode := regexp.MustCompile(`login=([A-Za-z0-9_-]{43})\n`)
	// run asserts the WHOLE output: the resolution banner every auth subcommand
	// prints, then tail. A minted code is matched by shape as <code> and returned.
	run := func(t *testing.T, st station, wantRC int, tail string, args ...string) string {
		t.Helper()
		var out strings.Builder
		if rc := cmdLoginLink(args, st.env, &out); rc != wantRC {
			t.Fatalf("login-link %q: want rc %d, got %d output=%s", args, wantRC, rc, out.String())
		}
		code := ""
		if m := linkCode.FindStringSubmatch(out.String()); m != nil {
			code = m[1]
		}
		got := linkCode.ReplaceAllString(out.String(), "login=<code>\n")
		want := fmt.Sprintf(
			"[ocserverd] login-link: station     = not a station folder of this account — see the database below\n"+
				"[ocserverd] login-link: config file = none (looked at %s, from $OC_CONFIG)\n"+
				"[ocserverd] login-link: to point this run at a config file, set OC_CONFIG=/path/to/oc.toml; it is set now, but names a file that is not there, and while it is set ./oc.toml is not consulted. Without one, nothing is read from oc.toml — $OC_DATABASE_URL and the built-in defaults decide the rest.\n"+
				"[ocserverd] login-link: database    = %s (DSN %s), from $OC_DATABASE_URL\n",
			st.configPath, st.dbPath, st.dsn) + tail
		if got != want {
			t.Fatalf("login-link %q output:\n got %q\nwant %q", args, got, want)
		}
		return code
	}
	const (
		enabledOut  = "[ocserverd] login-link: enabled — `ocserverd login-link` now mints one-time owner login links\n"
		disabledOut = "[ocserverd] login-link: disabled — every login link is refused\n"
		refusedOut  = "[ocserverd] login-link: login links are disabled on this station — run `ocserverd login-link enable` first; no link was minted\n"
		mintedOut   = "[ocserverd] login-link: valid for 10 minutes and for one login; minting another invalidates it\n"
	)
	redeemStatus := func(t *testing.T, st station, code string) int {
		t.Helper()
		status, _ := apiJSON(t, st.h, "POST", "/api/auth/login-link", "", `{"code":"`+code+`"}`)
		return status
	}

	t.Run("while disabled minting exits 3 with a refusal and stores no code", func(t *testing.T) {
		st := newStation(t)

		run(t, st, 3, refusedOut)

		stored, err := st.d.GetSetting(settingLoginLink)
		if err != nil || stored != nil {
			t.Fatalf("a refused mint stored a code: %v %v", stored, err)
		}
	})

	t.Run("after enable the link printed last redeems once at the running station", func(t *testing.T) {
		st := newStation(t)

		run(t, st, 0, enabledOut, "enable")
		code := run(t, st, 0, mintedOut+"/?login=<code>\n")

		if status := redeemStatus(t, st, code); status != 200 {
			t.Fatalf("first redeem: want 200, got %d", status)
		}
		if status := redeemStatus(t, st, code); status != 401 {
			t.Fatalf("second redeem: want 401, got %d", status)
		}
	})

	t.Run("--base-url prefixes the printed link", func(t *testing.T) {
		st := newStation(t)
		run(t, st, 0, enabledOut, "enable")

		spaced := run(t, st, 0, mintedOut+"https://station.example/?login=<code>\n", "--base-url", "https://station.example/")
		joined := run(t, st, 0, mintedOut+"https://station.example/?login=<code>\n", "--base-url=https://station.example")

		if status := redeemStatus(t, st, spaced); status != 401 {
			t.Fatalf("superseded link: want 401, got %d", status)
		}
		if status := redeemStatus(t, st, joined); status != 200 {
			t.Fatalf("latest link: want 200, got %d", status)
		}
	})

	t.Run("disable refuses the minted link and further mints, and a re-enable does not revive it", func(t *testing.T) {
		st := newStation(t)
		run(t, st, 0, enabledOut, "enable")
		code := run(t, st, 0, mintedOut+"/?login=<code>\n")

		run(t, st, 0, disabledOut, "disable")

		if status := redeemStatus(t, st, code); status != 401 {
			t.Fatalf("redeem after disable: want 401, got %d", status)
		}
		run(t, st, 3, refusedOut)

		run(t, st, 0, enabledOut, "enable")
		if status := redeemStatus(t, st, code); status != 401 {
			t.Fatalf("redeem after re-enable: want 401, got %d", status)
		}
		fresh := run(t, st, 0, mintedOut+"/?login=<code>\n")
		if status := redeemStatus(t, st, fresh); status != 200 {
			t.Fatalf("fresh link after re-enable: want 200, got %d", status)
		}
	})
}

func TestApplyCtxOverrides(t *testing.T) {
	t.Run("absent rows keep ordinary values except for the derived notice point", func(t *testing.T) {
		d := newAPITestDAL(t)
		cfg := SseContextHighConfig{NoticePct: 99, HandoverPct: 70, MinBootSecs: 1.5, StaleGuard: true}
		if err := applyCtxOverrides(d, &cfg); err != nil {
			t.Fatalf("applyCtxOverrides: %v", err)
		}
		want := SseContextHighConfig{NoticePct: 60, HandoverPct: 70, MinBootSecs: 1.5, StaleGuard: true}
		if cfg != want {
			t.Fatalf("absent rows: got=%+v want=%+v", cfg, want)
		}
	})

	t.Run("stored rows override all corresponding context values", func(t *testing.T) {
		d := newAPITestDAL(t)
		for key, value := range map[string]string{
			settingCtxHandoverPct: "75",
			settingCtxNoticePct:   "65",
			settingCtxMinBootSecs: "12.5",
			settingCtxStaleGuard:  "false",
		} {
			if err := d.PutSetting(key, value); err != nil {
				t.Fatalf("PutSetting(%q): %v", key, err)
			}
		}
		cfg := SseContextHighConfig{NoticePct: 10, HandoverPct: 20, MinBootSecs: 1, StaleGuard: true}
		if err := applyCtxOverrides(d, &cfg); err != nil {
			t.Fatalf("applyCtxOverrides: %v", err)
		}
		want := SseContextHighConfig{NoticePct: 65, HandoverPct: 75, MinBootSecs: 12.5, StaleGuard: false}
		if cfg != want {
			t.Fatalf("stored rows did not fully override context: got=%+v want=%+v", cfg, want)
		}
	})

	t.Run("malformed stored values return named errors", func(t *testing.T) {
		cases := []struct {
			name  string
			key   string
			value string
			want  string
		}{
			{name: "handover integer", key: settingCtxHandoverPct, value: "bad", want: `settings ctx.handover_pct: not an integer: "bad"`},
			{name: "notice integer", key: settingCtxNoticePct, value: "bad", want: `settings ctx.notice_pct: not a non-negative integer: "bad"`},
			{name: "minimum boot number", key: settingCtxMinBootSecs, value: "bad", want: `settings ctx.min_boot_secs: not a number: "bad"`},
			{name: "stale guard boolean", key: settingCtxStaleGuard, value: "bad", want: `settings ctx.stale_guard: not a bool: "bad"`},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				d := newAPITestDAL(t)
				if err := d.PutSetting(tc.key, tc.value); err != nil {
					t.Fatalf("PutSetting(%q): %v", tc.key, err)
				}
				cfg := defaultSseContextHigh()
				err := applyCtxOverrides(d, &cfg)
				if err == nil {
					t.Fatal("malformed context setting must return an error")
				}
				if err.Error() != tc.want {
					t.Fatalf("malformed context error: got=%q want=%q", err, tc.want)
				}
			})
		}
	})
}
