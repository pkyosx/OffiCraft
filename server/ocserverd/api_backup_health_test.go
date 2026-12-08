// Skeleton generated from server/ocserverd/api_backup_health.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestHandleGetBackupHealthApiBackupHealthGet(t *testing.T) {
	t.Run("a server whose watchdog was never armed reports unknown rather than an error", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs": 86400,
			"status":               "unknown",
			"code":                 "",
			"detail":               "backup health is not being watched on this server",
			"stale_after_secs":     172800,
		})
		dashboard.wantFrames()
	})

	t.Run("an armed watchdog that has not evaluated yet is still unknown, and says which kind of unknown", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.backupHealth = newBackupHealthMonitor(d, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs": 86400,
			"status":               "unknown",
			"code":                 "",
			"detail":               "the backup watchdog has not reported yet",
			"stale_after_secs":     172800,
		})
		dashboard.wantFrames()
	})

	t.Run("a durable healthy verdict is served through with its stamps and the age derived from them", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.backupHealth = newBackupHealthMonitor(d, "")
		if err := api.backupHealth.save(backupHealthState{
			CheckedTS: 1788000000, NewestBackupTS: 1787990000,
		}); err != nil {
			t.Fatalf("save: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs":   86400,
			"status":                 "healthy",
			"code":                   "",
			"detail":                 "",
			"checked_ts":             1788000000,
			"newest_backup_ts":       1787990000,
			"newest_backup_age_secs": 10000,
			"stale_after_secs":       172800,
		})
		dashboard.wantFrames()
	})

	t.Run("a durable incident is served as unhealthy, carrying its code, its detail and when it started", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.backupHealth = newBackupHealthMonitor(d, "")
		if err := api.backupHealth.save(backupHealthState{
			Code: "stale", Detail: "the newest scheduled backup is too old",
			SinceTS: 1787900000, CheckedTS: 1788000000, NewestBackupTS: 1787990000,
		}); err != nil {
			t.Fatalf("save: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs":   86400,
			"status":                 "unhealthy",
			"code":                   "stale",
			"detail":                 "the newest scheduled backup is too old",
			"since_ts":               1787900000,
			"checked_ts":             1788000000,
			"newest_backup_ts":       1787990000,
			"newest_backup_age_secs": 10000,
			"stale_after_secs":       172800,
		})
		dashboard.wantFrames()
	})

	t.Run("a configured health endpoint includes both backup pools and their oldest times", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		if err := os.MkdirAll(backupDirFor(dbPath), 0o700); err != nil {
			t.Fatalf("make backup directory: %v", err)
		}
		backupTestWriteFile(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-110000-manual.db"))
		backupTestWriteFile(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-120000-scheduled.db"))
		backupTestWriteFile(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-100000-premigration.db"))
		backupTestWriteGitSHA(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-120000-scheduled.db"), "abc123")
		backupTestWriteGitSHA(t, filepath.Join(backupDirFor(dbPath), "officraft-20260908-100000-premigration.db"), "def456")
		api.backupHealth = newBackupHealthMonitor(d, dbPath)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs":     86400,
			"next_scheduled_backup_ts": apiAnyNumber,
			"backup_pools": []any{
				map[string]any{
					"pool":             "routine",
					"backup_count":     2,
					"oldest_backup_ts": float64(time.Date(2026, 9, 8, 11, 0, 0, 0, time.UTC).Unix()),
					"backups": []any{
						map[string]any{
							"backup_ts":      float64(time.Date(2026, 9, 8, 12, 0, 0, 0, time.UTC).Unix()),
							"backup_type":    "scheduled",
							"server_git_sha": "abc123",
						},
						map[string]any{
							"backup_ts":      float64(time.Date(2026, 9, 8, 11, 0, 0, 0, time.UTC).Unix()),
							"backup_type":    "manual",
							"server_git_sha": nil,
						},
					},
				},
				map[string]any{
					"pool":             "premigration",
					"backup_count":     1,
					"oldest_backup_ts": float64(time.Date(2026, 9, 8, 10, 0, 0, 0, time.UTC).Unix()),
					"backups": []any{
						map[string]any{
							"backup_ts":      float64(time.Date(2026, 9, 8, 10, 0, 0, 0, time.UTC).Unix()),
							"backup_type":    "premigration",
							"server_git_sha": "def456",
						},
					},
				},
			},
			"status":           "unknown",
			"code":             "",
			"detail":           "the backup watchdog has not reported yet",
			"stale_after_secs": 172800,
		})
		dashboard.wantFrames()
	})

	t.Run("an unreadable backup directory reports unavailable inventory", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		dbPath := filepath.Join(t.TempDir(), "officraft.db")
		backupTestWriteFile(t, backupDirFor(dbPath))
		api.backupHealth = newBackupHealthMonitor(d, dbPath)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs": 86400,
			"backup_pools": []any{
				map[string]any{"pool": "routine", "backup_count": nil, "backups": nil, "oldest_backup_ts": nil},
				map[string]any{"pool": "premigration", "backup_count": nil, "backups": nil, "oldest_backup_ts": nil},
			},
			"status":           "unknown",
			"code":             "",
			"detail":           "the backup watchdog has not reported yet",
			"stale_after_secs": 172800,
		})
		dashboard.wantFrames()
	})

	t.Run("a request carrying no credentials answers 401", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		housekeeper := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/backup-health", housekeeper, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
	})

	t.Run("an ignored request body does not change the unknown watchdog response", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/backup-health", owner, "{{{")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"backup_interval_secs": 86400,
			"status":               "unknown",
			"code":                 "",
			"detail":               "backup health is not being watched on this server",
			"stale_after_secs":     172800,
		})
	})
}
