package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// diskTestStation lays out <root>/server/data like a real station. Sizes are
// written with real bytes because the measurement counts allocated blocks
// (APFS: 4 KiB each, directories 0), not st_size.
//
//	officraft.db      8192 B  -> 8192
//	officraft.db-wal  5000 B  -> 8192
//	officraft-attachments.db  4096 B  -> 4096
//	backups/officraft-20261004-074132-scheduled.db     4096 B  -> 4096
//	backups/officraft-20261004-135205-manual.db           1 B  -> 4096
//	backups/officraft-20261005-101345-premigration.db 10000 B  -> 12288
func diskTestStation(t *testing.T) (root, dbPath string) {
	t.Helper()
	root = t.TempDir()
	data := filepath.Join(root, "server", "data")
	diskTestWrite(t, filepath.Join(data, "officraft.db"), 8192)
	diskTestWrite(t, filepath.Join(data, "officraft.db-wal"), 5000)
	diskTestWrite(t, filepath.Join(data, "officraft-attachments.db"), 4096)
	diskTestWrite(t, filepath.Join(data, "backups", "officraft-20261004-074132-scheduled.db"), 4096)
	diskTestWrite(t, filepath.Join(data, "backups", "officraft-20261004-135205-manual.db"), 1)
	diskTestWrite(t, filepath.Join(data, "backups", "officraft-20261005-101345-premigration.db"), 10000)
	return root, filepath.Join(data, "officraft.db")
}

func diskTestWrite(t *testing.T, path string, size int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	buf := make([]byte, size)
	for i := range buf {
		buf[i] = byte(i%251 + 1)
	}
	if err := os.WriteFile(path, buf, 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func diskTestInt(n int) *int { return &n }

// diskTestOldCopies puts two old database copies beside the database, one a
// file named after it and one a retreat-* directory, plus a file that is
// neither; diskTestOldCopiesBytes is what the two take.
//
//	officraft.db.bak-pre-v0.5.28   4096 B -> 4096
//	retreat-t-dd7a/RETREAT.dbfile  8000 B -> 8192, plus the directory itself
//	notes.txt                      4096 B (not a copy)
func diskTestOldCopies(t *testing.T, dbPath string) {
	t.Helper()
	dir := filepath.Dir(dbPath)
	diskTestWrite(t, dbPath+".bak-pre-v0.5.28", 4096)
	diskTestWrite(t, filepath.Join(dir, "retreat-t-dd7a", "RETREAT.dbfile"), 8000)
	diskTestWrite(t, filepath.Join(dir, "notes.txt"), 4096)
}

func diskTestOldCopiesBytes(t *testing.T) int {
	return 12288 + diskTestDirBytes(t)
}

// diskTestDirBytes is what this host's filesystem allocates to a directory
// holding one small file, read from the filesystem rather than assumed: APFS
// allocates 0, ext4 one 4 KiB block. The measurement counts directories as du
// does, so a fixture's expected bytes include its directories.
func diskTestDirBytes(t *testing.T) int {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "probe")
	diskTestWrite(t, filepath.Join(dir, "f"), 1)
	var st syscall.Stat_t
	if err := syscall.Stat(dir, &st); err != nil {
		t.Fatalf("stat %s: %v", dir, err)
	}
	return int(st.Blocks) * 512
}

func TestMeasureServerDisk(t *testing.T) {
	at := time.Unix(1759500000, 500_000_000)

	t.Run("backup metadata is counted with its engine backup", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		metadata := backupGitSHAPath(filepath.Join(backupDirFor(dbPath), "officraft-20261004-074132-scheduled.db"))
		diskTestWrite(t, metadata, 1)
		metadataBytes, err := treeAllocatedBytes(metadata)
		if err != nil {
			t.Fatalf("measure metadata: %v", err)
		}

		apiWantValue(t, "sample", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480 + int(metadataBytes)),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under a database inside the station root, the database counts the db and wal blocks and backups count the whole tree", func(t *testing.T) {
		root, dbPath := diskTestStation(t)

		apiWantValue(t, "sample", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under old database copies beside the database, a file named after it and a retreat-* directory count and nothing else does", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		diskTestOldCopies(t, dbPath)
		apiWantValue(t, "sample", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(diskTestOldCopiesBytes(t)),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under files in backups/ the engine does not rotate — a half-written .partial and its journal, a directory, a file by hand — they count as old copies, not backups; the pre-migration pool's snapshots stay backups", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		dir := backupDirFor(dbPath)
		diskTestWrite(t, filepath.Join(dir, "officraft-20260811-012749-premigration.db.partial"), 8000)
		diskTestWrite(t, filepath.Join(dir, "officraft-20260811-012749-premigration.db.partial-journal"), 100)
		diskTestWrite(t, filepath.Join(dir, "old", "officraft-20250101-000000-scheduled.db"), 4096)
		diskTestWrite(t, filepath.Join(dir, "notes.txt"), 1)
		apiWantValue(t, "sample", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(8192 + 4096 + 4096 + 4096 + diskTestDirBytes(t)),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under a shared-memory file beside the database, its blocks are added to the database", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		diskTestWrite(t, dbPath+"-shm", 100)

		apiWantValue(t, "sample", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(24576),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under a station root elsewhere or unknown, the database is reported outside it", func(t *testing.T) {
		_, dbPath := diskTestStation(t)
		for name, stationRoot := range map[string]string{"elsewhere": t.TempDir(), "unknown": ""} {
			apiWantValue(t, name, any(measureServerDisk(dbPath, stationRoot, at)), any(serverDiskSample{
				DatabaseBytes:  diskTestInt(20480),
				BackupsBytes:   diskTestInt(20480),
				OldCopiesBytes: diskTestInt(0),
				MeasuredAt:     1759500000.5,
			}))
		}
	})

	t.Run("under a station root named through a symlink, the database is still inside it", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		link := filepath.Join(t.TempDir(), "station")
		if err := os.Symlink(root, link); err != nil {
			t.Fatalf("symlink: %v", err)
		}

		apiWantValue(t, "sample", any(measureServerDisk(dbPath, link, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("under no backup directory, backups are 0; under no database file, the database is null while backups are still measured", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		if err := os.RemoveAll(backupDirFor(dbPath)); err != nil {
			t.Fatalf("remove backups: %v", err)
		}
		apiWantValue(t, "no backups", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(0),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))

		root, dbPath = diskTestStation(t)
		if err := os.Remove(dbPath); err != nil {
			t.Fatalf("remove db: %v", err)
		}
		apiWantValue(t, "no database", any(measureServerDisk(dbPath, root, at)), any(serverDiskSample{
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000.5,
			DBInStationRoot: true,
		}))
	})

	t.Run("a measurement deletes nothing", func(t *testing.T) {
		root, dbPath := diskTestStation(t)
		measureServerDisk(dbPath, root, at)
		for _, rel := range []string{"officraft.db", "officraft.db-wal", "backups/officraft-20261004-074132-scheduled.db", "backups/officraft-20261004-135205-manual.db", "backups/officraft-20261005-101345-premigration.db"} {
			if _, err := os.Stat(filepath.Join(filepath.Dir(dbPath), rel)); err != nil {
				t.Fatalf("%s: %v", rel, err)
			}
		}
	})
}

func TestRunServerDiskUsage(t *testing.T) {
	t.Run("each pass rotates serve.log before measuring and deletes rotated copies by the log_keep_days setting in force", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		root, dbPath := diskTestStation(t)
		logDir := t.TempDir()
		f, path := logRotateTestLog(t, logDir)
		logRotateTestWrite(t, f, "monday\n")
		logRotateTestTouch(t, logDir, "serve.log.2026-12-07", "serve.log.2026-12-06")
		api.serveLog = &logRotator{
			logs: []dailyLog{{path: path, fds: []int{int(f.Fd())}}},
			birthTime: func(fs.FileInfo) (time.Time, bool) {
				return time.Date(2026, 12, 1, 0, 0, 0, 0, logRotateTestZone), true
			},
			open: openLogForAppend,
			dup:  dupOnto,
			logf: func(string, ...any) {},
		}
		if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"log_keep_days":2}`); status != 200 {
			t.Fatalf("PATCH: %d %v", status, data)
		}
		now := time.Date(2026, 12, 9, 0, 30, 0, 0, logRotateTestZone)

		api.runServerDiskUsage(dbPath, root, func() time.Time { return now }, func(time.Duration) bool { return false })

		logRotateTestWant(t, logDir, map[string]string{
			"serve.log":            "",
			"serve.log.2026-12-08": "monday\n",
			"serve.log.2026-12-07": "serve.log.2026-12-07",
		})
	})

	t.Run("the first measurement lands before the first wait; an interval lowered from a day to 600 s after 600 s have passed measures at the next wake, and one raised before it is due measures nothing early", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		root, dbPath := diskTestStation(t)
		patch := func(body string) {
			if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, body); status != 200 {
				t.Fatalf("PATCH: %d %v", status, data)
			}
		}
		patch(`{"disk_usage_interval_secs":86400}`)
		start := time.Unix(1759500000, 0)
		now := start
		var waits []time.Duration
		var measuredAt []float64
		var seenAtFirstWait *serverDiskSample
		sleep := func(d time.Duration) bool {
			waits = append(waits, d)
			if len(waits) == 1 {
				seenAtFirstWait = api.serverDisk.Load()
			}
			if at := api.serverDisk.Load().MeasuredAt; len(measuredAt) == 0 || measuredAt[len(measuredAt)-1] != at {
				measuredAt = append(measuredAt, at)
			}
			if len(measuredAt) == 3 {
				return false
			}
			now = now.Add(d)
			switch now.Sub(start) {
			case 900 * time.Second:
				patch(`{"disk_usage_interval_secs":600}`)
			case 1260 * time.Second:
				patch(`{"disk_usage_interval_secs":1200}`)
			}
			return true
		}

		api.runServerDiskUsage(dbPath, root, func() time.Time { return now }, sleep)

		apiWantValue(t, "measured at", any(measuredAt), any([]float64{1759500000, 1759500900, 1759502100}))
		wantWaits := make([]time.Duration, 36)
		for i := range wantWaits {
			wantWaits[i] = time.Minute
		}
		apiWantValue(t, "waits", any(waits), any(wantWaits))
		apiWantValue(t, "sample at the first wait", any(*seenAtFirstWait), any(serverDiskSample{
			DatabaseBytes:   diskTestInt(20480),
			BackupsBytes:    diskTestInt(20480),
			OldCopiesBytes:  diskTestInt(0),
			MeasuredAt:      1759500000,
			DBInStationRoot: true,
		}))
	})
}
