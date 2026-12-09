package main

import (
	"bufio"
	"context"
	"io"
	"os"
	osexec "os/exec"
	"path/filepath"
	"reflect"
	"syscall"
	"testing"
	"time"
)

func TestClearInterruptedBackups(t *testing.T) {
	if dir := os.Getenv("OFFICRAFT_BACKUP_WRITER_CHILD_DIR"); dir != "" {
		unlock, err := lockBackupDir(dir, syscall.LOCK_SH)
		if err != nil {
			t.Fatalf("child lock: %v", err)
		}
		defer unlock()
		os.Stdout.WriteString("writing\n")
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}

	t.Run("leaves the partial files alone while another process is writing a backup, and removes them once it is gone", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "backups")
		backupTestPlantLeftovers(t, dir)

		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		child := osexec.CommandContext(ctx, os.Args[0], "-test.run", "^TestClearInterruptedBackups$")
		child.Env = append(os.Environ(), "OFFICRAFT_BACKUP_WRITER_CHILD_DIR="+dir)
		stdin, err := child.StdinPipe()
		if err != nil {
			t.Fatalf("child stdin: %v", err)
		}
		stdout, err := child.StdoutPipe()
		if err != nil {
			t.Fatalf("child stdout: %v", err)
		}
		if err := child.Start(); err != nil {
			t.Fatalf("start child: %v", err)
		}
		line, err := bufio.NewReader(stdout).ReadString('\n')
		if err != nil || line != "writing\n" {
			t.Fatalf("child said %q (%v), want %q", line, err, "writing\n")
		}

		clearInterruptedBackups(dir)
		whileWriting := []string{
			"my-copy.db.partial",
			"notes.txt",
			"officraft-20260901-020000-premigration.db.git-sha.partial",
			"officraft-20260901-020000-premigration.db.partial",
			"officraft-20260901-020000-premigration.db.partial-journal",
			"officraft-20260902-030000-scheduled.db.partial",
			"officraft-20260903-040000-custom.db.partial",
			"officraft-20260904-050000-premigration.db",
			"officraft-20260904-050000-premigration.db.git-sha",
			"officraft-20260905-060000-scheduled.db",
			"officraft-20260905-060000-scheduled.db.git-sha",
			"officraft-by-hand.db.partial",
			"officraft.db.bak-pre-upgrade",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, whileWriting) {
			t.Errorf("backup directory while the other process writes =\n%q\nwant\n%q", got, whileWriting)
		}

		_ = stdin.Close()
		_, _ = io.Copy(io.Discard, stdout)
		if err := child.Wait(); err != nil {
			t.Fatalf("child: %v", err)
		}

		clearInterruptedBackups(dir)
		after := []string{
			"my-copy.db.partial",
			"notes.txt",
			"officraft-20260903-040000-custom.db.partial",
			"officraft-20260904-050000-premigration.db",
			"officraft-20260904-050000-premigration.db.git-sha",
			"officraft-20260905-060000-scheduled.db",
			"officraft-20260905-060000-scheduled.db.git-sha",
			"officraft-by-hand.db.partial",
			"officraft.db.bak-pre-upgrade",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, after) {
			t.Errorf("backup directory after the other process exited =\n%q\nwant\n%q", got, after)
		}
	})

	t.Run("leaves a directory and a symlink alone even when they bear a partial file's name", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "backups")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("create backup dir: %v", err)
		}
		backupTestWriteFile(t, filepath.Join(dir, "notes.txt"))
		backupTestWriteFile(t, filepath.Join(dir, "officraft-20260901-020000-premigration.db.partial"))
		if err := os.Mkdir(filepath.Join(dir, "officraft-20260902-030000-scheduled.db.partial"), 0o700); err != nil {
			t.Fatalf("create directory: %v", err)
		}
		if err := os.Symlink("notes.txt", filepath.Join(dir, "officraft-20260903-040000-manual.db.partial")); err != nil {
			t.Fatalf("create symlink: %v", err)
		}

		clearInterruptedBackups(dir)
		want := []string{
			"notes.txt",
			"officraft-20260902-030000-scheduled.db.partial",
			"officraft-20260903-040000-manual.db.partial",
		}
		if got := backupTestListDir(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("backup directory after cleanup =\n%q\nwant\n%q", got, want)
		}
	})

	t.Run("a missing backup directory is already clean", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "backups")
		clearInterruptedBackups(dir)
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("backup directory error = %v, want not exist", err)
		}
	})
}
