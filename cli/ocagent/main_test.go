package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// wantUsage is the synopsis both zero-configuration surfaces print, byte for byte.
const wantUsage = `usage: ocagent <subcommand> [flags]
  officraft agent-runtime (Plane A) thin shell.

subcommands:
  listen          hold the SSE downlink: chat (refetch) + work wakes
  context-report  statusLine reporter: stdin statusLine JSON → POST /api/agent/context
  suicide         self-terminate: kill my own tmux session (OC_SESSION) → SSE drops → offline
  download        fetch a chat attachment blob to a local file (streaming; --out <dir>)
  upload          stream a local file into the attachment store (prints the att id)
  secret          use an owner-stored secret by id: list, show, run (env + masked output), write (0600 file); never prints a value
  diff            print a compare-screen link (a host-less /diff path) for two attachment ids / document versions
  guard-bash      PreToolUse hook: refuse the removal shapes that stall a headless member
  guard-permission PermissionRequest hook: refuse every confirmation prompt nobody is here to answer
  model-call-report Stop / StopFailure hook: record the turn's outcome; report a failure to monitoring at once
  activity-report session / turn / sub-agent hooks: report what this session is busy with or waiting on
  version         print this build's identity: build.sha, VCS stamp when present, self-hash
`

func TestUsage(t *testing.T) {
	var out bytes.Buffer
	usage(&out)
	if out.String() != wantUsage {
		t.Errorf("usage printed\n%s\nwant\n%s", out.String(), wantUsage)
	}
}

func TestRealMain(t *testing.T) {
	t.Run("a launch that named nothing prints the synopsis and exits 2", func(t *testing.T) {
		var out bytes.Buffer
		if rc := realMain(nil, testEnv(nil), strings.NewReader(""), &out); rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		if out.String() != wantUsage {
			t.Errorf("printed\n%s\nwant\n%s", out.String(), wantUsage)
		}
	})

	for _, name := range []string{"help", "--help", "-h"} {
		t.Run("`"+name+"` prints the synopsis and exits 0", func(t *testing.T) {
			var out bytes.Buffer
			if rc := realMain([]string{name}, testEnv(nil), strings.NewReader(""), &out); rc != 0 {
				t.Errorf("rc = %d, want 0 — asking is not an error", rc)
			}
			if out.String() != wantUsage {
				t.Errorf("printed\n%s\nwant\n%s", out.String(), wantUsage)
			}
		})
	}

	t.Run("an unknown subcommand names itself before the synopsis", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"roster"}, testEnv(nil), strings.NewReader(""), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		want := "[ocagent] unknown subcommand \"roster\"\n\n" + wantUsage
		if out.String() != want {
			t.Errorf("printed\n%s\nwant\n%s", out.String(), want)
		}
	})

	t.Run("download without an id refuses with its own one-line usage", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"download"}, testEnv(nil), strings.NewReader(""), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		want := "[ocagent] download: exactly one <attachment-id> argument is required\n" +
			"usage: ocagent download <attachment-id> [--out <dir>]\n"
		if out.String() != want {
			t.Errorf("printed %q, want %q", out.String(), want)
		}
	})

	t.Run("upload without a path refuses with its own one-line usage", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"upload"}, testEnv(nil), strings.NewReader(""), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		want := "[ocagent] upload: exactly one <path> argument is required\n" +
			"usage: ocagent upload <path>\n"
		if out.String() != want {
			t.Errorf("printed %q, want %q", out.String(), want)
		}
	})

	t.Run("upload --mime is refused as an unknown flag and sends nothing", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"upload", "--mime", "image/png", "shot"}, testEnv(nil), strings.NewReader(""), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		if !strings.HasPrefix(out.String(), "flag provided but not defined: -mime\nusage: ocagent upload <path>\n") {
			t.Errorf("printed %q, want the unknown-flag error then the upload usage", out.String())
		}
	})

	// frontend/src/components/MarkdownPreviewOverlay.test.tsx runs this same
	// file against the reader, so the help prints only code that has run.
	snippetBytes, err := os.ReadFile("doc_comments_snippet.html")
	if err != nil {
		t.Fatal(err)
	}
	snippet := string(snippetBytes)
	for _, tc := range []struct {
		name  string
		wants []string
	}{
		{"upload", []string{
			"usage: ocagent upload <path>\n",
			"line 1  the attachment id (att-…)",
			"line 2  the server's JSON for it: {\"id\": …, \"mime\": …, \"filename\": …}",
			"4  the server refused the file (HTTP 400): it is empty, over the size limit,",
			"its extension alone decides\nthe media type",
			"(including no extension) is application/octet-stream and downloads.",
			"cookies and other browser storage throw SecurityError.",
			"comment on any text he selects in it (his\nmessage quotes that text, shows the text around it, and names a line of the\npage's source only if exactly one place there, tags aside and not counting\ncomments, <head>, <title>, <script>, <style>, <noscript> or <template>, holds\nthat text with the same text around it: the line of that place; text your\npage's script adds, removes or changes is not in the source and can make that\nline wrong, so write the text into the HTML) and on a part you mark,\nby clicking it:",
			`data-oc-anchor="<id>" (1–128 characters`,
			"His comment on a marked part names it as\n  Where: line <n> of the HTML source, block \"<label>\" (#<id>)\ngiving the line only if exactly one element in the source carries that id (a\ncopy inside a comment, <script>, <style> or <template> does not count; one\ninside <noscript> or <head> does), so give each id to one element written in\nthe HTML. A click inside it",
			"or on an element you give data-oc-interactive,\nstays the page's own instead of starting a comment (so mark a <details>, not\nits <summary>). Embed images inside the page as data: URIs, not by attachment\nURL: attachment URLs do not load in the comment viewer.\n\n" + snippet + "\nstdout on success",
		}},
		{"download", []string{
			"usage: ocagent download <attachment-id> [--out <dir>]\n",
			"tmp/attachments/ under the current directory.",
			"stdout on success: one line, the absolute path of the written file.",
			"4  HTTP 404: no attachment with that id on the station OC_BASE points at\n     (which may be the wrong station)",
		}},
		{"suicide", []string{
			"usage: ocagent suicide\n",
			"kills the tmux session named by OC_SESSION",
			"2  --help itself, or any other flag parse error (an unknown flag); nothing\n     is killed",
		}},
		{"diff", []string{
			"usage: ocagent diff <before> <after> [--label-before <text>] [--label-after <text>]\n",
		}},
	} {
		t.Run("`"+tc.name+" --help` prints the subcommand's own reference, not the bare flag list", func(t *testing.T) {
			var out bytes.Buffer
			realMain([]string{tc.name, "--help"}, testEnv(nil), strings.NewReader(""), &out)
			got := out.String()
			if !strings.HasPrefix(got, tc.wants[0]) {
				t.Errorf("%s --help starts %q, want it to start %q", tc.name, got[:min(len(got), len(tc.wants[0]))], tc.wants[0])
			}
			for _, want := range tc.wants[1:] {
				if !strings.Contains(got, want) {
					t.Errorf("%s --help is missing %q; printed:\n%s", tc.name, want, got)
				}
			}
		})
	}

	t.Run("an unparseable flag exits 2 without running the subcommand", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"context-report", "--bogus"}, testEnv(nil),
			strings.NewReader(`{"context_window":{"used_percentage":40}}`), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		want := "flag provided but not defined: -bogus\nUsage of ocagent context-report:\n"
		if out.String() != want {
			t.Errorf("printed %q, want %q — the status line must not be printed when the "+
				"launch itself was rejected", out.String(), want)
		}
	})

	t.Run("diff --external is an unknown flag: exit 2, the usage, and no link", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"diff", "att-0123456789ab", "att-ba9876543210", "--external"},
			testEnv(nil), strings.NewReader(""), &out)
		if rc != 2 {
			t.Errorf("rc = %d, want 2", rc)
		}
		if got := out.String(); !strings.HasPrefix(got, "flag provided but not defined: -external\nusage: ocagent diff ") ||
			strings.Contains(got, "/diff?after=") {
			t.Errorf("printed %q, want the unknown-flag line, then the usage, and no link", got)
		}
	})

	t.Run("activity-report prints nothing on stdout for any hook, even when its report fails", func(t *testing.T) {
		refused := httptest.NewServer(http.NotFoundHandler())
		refused.Close()
		for _, input := range []string{
			activityHook("SessionStart", `"source":"startup"`),
			activityHook("UserPromptSubmit", `"prompt":"hi"`),
			activityHook("SubagentStart", `"agent_id":"a1","agent_type":"Explore"`),
			activityHook("SubagentStop", `"agent_id":"a1","agent_type":"Explore"`),
			activityHook("Stop", `"background_tasks":[],"session_crons":[]`),
			activityHook("StopFailure", `"error":"rate_limit"`),
			agentPreToolUse("", "survey the repo"),
			agentPostToolUse("a1", "read cli/", `{"isAsync":true,"status":"async_launched","agentId":"b2"}`),
			"not json",
		} {
			t.Run(input, func(t *testing.T) {
				var out bytes.Buffer
				env := testEnv(map[string]string{"OC_BASE": refused.URL, "OC_TOKEN": "tok", "OC_ID": "kyle",
					"OC_AGENT_HOME": t.TempDir()})

				rc := realMain([]string{"activity-report"}, env, strings.NewReader(input), &out)

				if rc != 0 {
					t.Errorf("rc = %d, want 0", rc)
				}
				if out.Len() != 0 {
					t.Errorf("stdout = %q, want nothing — SessionStart and UserPromptSubmit feed it to the model", out.String())
				}
			})
		}
	})

	t.Run("context-report renders the status line and exits 0 with no station wired", func(t *testing.T) {
		var out bytes.Buffer
		rc := realMain([]string{"context-report"}, testEnv(map[string]string{"OC_HOME": t.TempDir()}),
			strings.NewReader(`{"context_window":{"used_percentage":40},"cost":{"total_cost_usd":2}}`),
			&out)
		if rc != 0 {
			t.Errorf("rc = %d, want 0 — a mis-wired agent's status line must keep working", rc)
		}
		want := "\x1b[90m████░░░░░░\x1b[0m \x1b[32m40%\x1b[0m\x1b[90m | \x1b[0m\x1b[33m$2.00\x1b[0m\n"
		if out.String() != want {
			t.Errorf("printed %q, want %q", out.String(), want)
		}
	})
}
