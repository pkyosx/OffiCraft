package main

import (
	"bytes"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestSecretRevealUplinkBody drives `secret run` against a live listener and
// compares the reveal body it sent against the frozen SecretRevealRequestDTO,
// and the answer it read against the frozen SecretValueDTO.
func TestSecretRevealUplinkBody(t *testing.T) {
	stubLocalZone(t)
	revealDeclared := frozenIngestProperties(t, "SecretRevealRequestDTO")
	valueDeclared := frozenIngestProperties(t, "SecretValueDTO")
	answered := []string{
		`{"id":"sec-000000000001","name":"n","note":"","value":"fake-value-1","expires_ts":null}`,
		`{"id":"rc-000000000002","name":"n","note":"","value":"fake-value-2","expires_ts":1767225600}`,
	}
	for _, entry := range answered {
		if bad := schemaViolations(entry, valueDeclared); len(bad) > 0 {
			t.Fatalf("the station's answer %s has keys the frozen schema refuses %v", entry, bad)
		}
	}
	var posts []capturedPost
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		posts = append(posts, capturedPost{path: r.URL.Path, auth: r.Header.Get("Authorization"), body: string(raw)})
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"secrets":[` + strings.Join(answered, ",") + `]}`))
	}))
	t.Cleanup(srv.Close)
	cfg := Config{BaseConfigured: true, Base: srv.URL, Token: "t"}

	var out, errOut bytes.Buffer
	rc := runSecretCommand(srv.Client(), cfg, []string{"A=sec-000000000001", "B=rc-000000000002"}, "", []string{"true"}, nil, nil, &out, &errOut)
	if rc != 0 {
		t.Fatalf("runSecretCommand returned %d (stderr %q), want 0", rc, errOut.String())
	}
	if want := "[ocagent] secret run: retrieved the value of rc-000000000002; the station destroys it automatically at " +
		"2026-01-01T00:00:00Z, and it can be retrieved again until then.\n"; errOut.String() != want {
		t.Errorf("stderr = %q, want %q", errOut.String(), want)
	}
	if len(posts) != 1 {
		t.Fatalf("sent %v, want exactly one reveal", posts)
	}
	reveal := posts[0]
	if bad := schemaViolations(reveal.body, revealDeclared); len(bad) > 0 {
		t.Errorf("reveal body has keys the frozen schema refuses %v; body=%s", bad, reveal.body)
	}
	if want := `{"ids":["sec-000000000001","rc-000000000002"]}`; reveal.body != want {
		t.Errorf("reveal body = %s, want %s", reveal.body, want)
	}

	walked := map[string]int{reveal.path: 1}
	committed := manifestUplinkPaths(t, "cli/ocagent/secret_wire_test.go")
	if !maps.Equal(walked, committed) {
		t.Errorf("cli/uplinks.json commits %v to this wire test but secret run posted %v", committed, walked)
	}
}
