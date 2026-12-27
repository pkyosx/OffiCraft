package main

import (
	"context"
	"net"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestLocalEntryPortTakenAtStart(t *testing.T) {
	start := func(t *testing.T, wait, heldFor time.Duration) (held, got, remembered int, logs []string) {
		t.Helper()
		oldWait, oldRetry := rememberedPortWait, rememberedPortRetry
		t.Cleanup(func() { rememberedPortWait, rememberedPortRetry = oldWait, oldRetry })
		rememberedPortWait, rememberedPortRetry = wait, 5*time.Millisecond

		holder, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		held = holder.Addr().(*net.TCPAddr).Port
		dir := plainTempDir(t)
		portFile := filepath.Join(dir, channelPortFile)
		writeOwnerOnly(t, portFile, strconv.Itoa(held)+"\n")
		if heldFor > 0 {
			time.AfterFunc(heldFor, func() { holder.Close() })
		}
		t.Cleanup(func() { holder.Close() })

		lines := &logLines{}
		e, err := newLocalEntry(dir, "http://127.0.0.1:1", dir, &channelDialer{}, lines.logf)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(e.close)
		remembered, err = strconv.Atoi(strings.TrimSpace(readTestFile(t, portFile)))
		if err != nil {
			t.Fatal(err)
		}
		return held, e.port, remembered, lines.get()
	}

	t.Run("a port that is freed while the warden waits is used again, so running members reconnect", func(t *testing.T) {
		held, got, remembered, logs := start(t, 10*time.Second, 100*time.Millisecond)
		if got != held || remembered != held {
			t.Errorf("listening on %d and remembering %d, want %d for both", got, remembered, held)
		}
		if len(logs) != 1 || !strings.Contains(logs[0], "is in use; waiting up to 10s") {
			t.Errorf("logs = %q, want one line that says the warden waits", logs)
		}
	})

	t.Run("a port that stays taken is replaced after the wait, and the log says who loses the connection", func(t *testing.T) {
		held, got, remembered, logs := start(t, 50*time.Millisecond, 0)
		if got == held || remembered != got {
			t.Errorf("listening on %d and remembering %d, want a new port instead of %d", got, remembered, held)
		}
		if len(logs) != 2 || !strings.Contains(logs[1], "members started before this restart lose their connection until restarted") {
			t.Errorf("logs = %q, want the wait and then the lost connection", logs)
		}
	})
}

func TestFreeEntryPortOnStop(t *testing.T) {
	t.Run("the next warden can listen on the port as soon as this one is told to stop", func(t *testing.T) {
		dir := plainTempDir(t)
		e, err := newLocalEntry(dir, "http://127.0.0.1:1", dir, &channelDialer{}, (&logLines{}).logf)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(e.close)
		ctx, stop := context.WithCancel(context.Background())
		freeEntryPortOnStop(ctx, e)
		// Until the entry serves, close does not reach its port, so a warden that
		// closed it at once would still look as if it held the port.
		entryRequest(t, e, "127.0.0.1:"+strconv.Itoa(e.port), nil).Body.Close()
		addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(e.port))
		if ln, err := net.Listen("tcp", addr); err == nil {
			ln.Close()
			t.Fatal("the port is free while the warden runs")
		}
		stop()
		waitPortFree(t, addr)
	})

	t.Run("a warden without a local entry stops as before", func(t *testing.T) {
		ctx, stop := context.WithCancel(context.Background())
		freeEntryPortOnStop(ctx, nil)
		stop()
	})
}

// waitPortFree polls: a port that is given back raises no event.
func waitPortFree(t *testing.T, addr string) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		ln, err := net.Listen("tcp", addr)
		if err == nil {
			ln.Close()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the port is still taken after the stop: %v", err)
		}
	}
}
