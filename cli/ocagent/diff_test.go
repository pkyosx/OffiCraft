package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const wantPathSideRefusal = "the before side \"./before.md\" is a file path, and diff does not upload files.\n" +
	"  Put the file in the store first, then pass the id it prints:\n" +
	"      ocagent upload ./before.md          → prints an id like att-0123456789ab\n" +
	"      ocagent diff <before id> <after id>\n" +
	"  If what you want to compare is already in the system (a task artifact, an\n" +
	"  attachment someone sent you), you already have its id — no upload needed.\n" +
	"  A side is a stored attachment id (att-…) or doc:<kind>/<key>/<at>/<field>."

func TestSideRefusal(t *testing.T) {
	cases := []struct {
		name  string
		arg   string
		which string
		want  string
	}{
		{"a stored attachment id is a side", "att-0123456789ab", "before", ""},
		{"a current document field is a side", "doc:task/T-1/current/body", "before", ""},
		{"a seed document field is a side", "doc:task/T-1/seed/body", "after", ""},
		{"a version id is a side", "doc:task/T-1/42/body", "after", ""},
		{"a punctuation-rich but legal segment is a side", "doc:task/T-1.a:b@c+d/current/body", "before", ""},

		{"an uppercase attachment id is not one", "att-0123456789AB", "before",
			"the before side \"att-0123456789AB\" is neither a stored attachment id " +
				"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
				"(doc:<kind>/<key>/<at>/<field>)."},
		{"a short attachment id is not one", "att-0123456789a", "after",
			"the after side \"att-0123456789a\" is neither a stored attachment id " +
				"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
				"(doc:<kind>/<key>/<at>/<field>)."},
		{"a padded attachment id is judged as given, never trimmed", " att-0123456789ab", "before",
			"the before side \" att-0123456789ab\" is neither a stored attachment id " +
				"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
				"(doc:<kind>/<key>/<at>/<field>)."},
		{"an empty argument is not a side", "", "after",
			"the after side \"\" is neither a stored attachment id " +
				"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
				"(doc:<kind>/<key>/<at>/<field>)."},

		{"a file path gets the sentence that teaches the upload flow", "./before.md", "before",
			wantPathSideRefusal},

		{"three segments is not a document address", "doc:task/T-1/current",
			"before", "\"doc:task/T-1/current\" is not a document address — it is " +
				"doc:<kind>/<key>/<at>/<field>, where <at> is current, seed or a version id."},
		{"five segments is not a document address", "doc:task/T-1/current/body/extra",
			"after", "\"doc:task/T-1/current/body/extra\" is not a document address — it is " +
				"doc:<kind>/<key>/<at>/<field>, where <at> is current, seed or a version id."},
		{"an empty kind is named", "doc:/T-1/current/body", "before",
			"\"doc:/T-1/current/body\" leaves its kind empty."},
		{"an empty key is named", "doc:task//current/body", "before",
			"\"doc:task//current/body\" leaves its key empty."},
		{"an empty field is named", "doc:task/T-1/current/", "after",
			"\"doc:task/T-1/current/\" leaves its field empty."},
		{"a traversal key is refused as a segment", "doc:task/../current/body", "before",
			"\"doc:task/../current/body\" has a key that is not a usable address segment: \"..\""},
		{"a dot key is refused as a segment", "doc:task/./current/body", "before",
			"\"doc:task/./current/body\" has a key that is not a usable address segment: \".\""},
		{"a spaced field is refused as a segment", "doc:task/T-1/current/body text", "after",
			"\"doc:task/T-1/current/body text\" has a field that is not a usable address segment: \"body text\""},
		{"an unknown <at> is named with what it must be", "doc:task/T-1/latest/body", "before",
			"\"doc:task/T-1/latest/body\" has an <at> of \"latest\" — it must be current, seed, " +
				"or a version id from list_document_history."},
		{"an empty <at> is named", "doc:task/T-1//body", "after",
			"\"doc:task/T-1//body\" has an <at> of \"\" — it must be current, seed, " +
				"or a version id from list_document_history."},
		{"a zero-leading version id is not a version id", "doc:task/T-1/042/body", "before",
			"\"doc:task/T-1/042/body\" has an <at> of \"042\" — it must be current, seed, " +
				"or a version id from list_document_history."},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := sideRefusal(tc.arg, tc.which); got != tc.want {
				t.Fatalf("sideRefusal(%q, %q) =\n%q\nwant\n%q", tc.arg, tc.which, got, tc.want)
			}
		})
	}
}

func TestLooksLikeAPath(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "leftovers"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Chdir(dir)

	cases := []struct {
		name string
		arg  string
		want bool
	}{
		{"a forward slash makes it a path", "tmp/before.md", true},
		{"a backslash makes it a path", `tmp\before.md`, true},
		{"a leading tilde makes it a path", "~/before.md", true},
		{"a dot-extension makes it a path", "before.md", true},
		{"a bare name that really is on disk makes it a path", "leftovers", true},
		{"a bare name that is on nothing is not a path", "notthere", false},
		{"an empty argument is not a path", "", false},
		{"an attachment id is not a path", "att-0123456789ab", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := looksLikeAPath(tc.arg); got != tc.want {
				t.Fatalf("looksLikeAPath(%q) = %v, want %v", tc.arg, got, tc.want)
			}
		})
	}
}

func TestCmdDiff(t *testing.T) {
	t.Run("the link is a host-less /diff path", func(t *testing.T) {
		var out, errOut bytes.Buffer
		rc := cmdDiff("att-0123456789ab", "att-ba9876543210", "Old", "New", &out, &errOut)
		want := "/diff?after=att-ba9876543210&before=att-0123456789ab" +
			"&label_after=New&label_before=Old\n"
		if rc != 0 || out.String() != want || errOut.String() != "" {
			t.Fatalf("got (%d, %q, %q), want (0, %q, \"\")", rc, out.String(), errOut.String(), want)
		}
	})

	t.Run("labels are trimmed and a whitespace-only label is left out", func(t *testing.T) {
		var out, errOut bytes.Buffer
		rc := cmdDiff("doc:task/T-1/seed/body", "doc:task/T-1/current/body", "  Seed  ", "   ", &out, &errOut)
		want := "/diff?after=doc%3Atask%2FT-1%2Fcurrent%2Fbody" +
			"&before=doc%3Atask%2FT-1%2Fseed%2Fbody&label_before=Seed\n"
		if rc != 0 || out.String() != want {
			t.Fatalf("got (%d, %q), want (0, %q)", rc, out.String(), want)
		}
	})

	t.Run("a bad before side refuses before anything is printed", func(t *testing.T) {
		var out, errOut bytes.Buffer
		rc := cmdDiff("./before.md", "att-ba9876543210", "", "", &out, &errOut)
		want := "[ocagent] diff: " + wantPathSideRefusal + "\n"
		if rc != 2 || errOut.String() != want || out.String() != "" {
			t.Fatalf("got (%d, %q, %q), want (2, \"\", the path refusal)", rc, out.String(), errOut.String())
		}
	})

	t.Run("a bad after side is judged too, and named as the after side", func(t *testing.T) {
		var out, errOut bytes.Buffer
		rc := cmdDiff("att-0123456789ab", "nonsense", "", "", &out, &errOut)
		want := "[ocagent] diff: the after side \"nonsense\" is neither a stored attachment id " +
			"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
			"(doc:<kind>/<key>/<at>/<field>).\n"
		if rc != 2 || errOut.String() != want || out.String() != "" {
			t.Fatalf("got (%d, %q, %q), want (2, \"\", the after refusal)", rc, out.String(), errOut.String())
		}
	})

	t.Run("two bad sides cost one message, the before one", func(t *testing.T) {
		var out, errOut bytes.Buffer
		rc := cmdDiff("nonsense-a", "nonsense-b", "", "", &out, &errOut)
		want := "[ocagent] diff: the before side \"nonsense-a\" is neither a stored attachment id " +
			"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address " +
			"(doc:<kind>/<key>/<at>/<field>).\n"
		if rc != 2 || errOut.String() != want {
			t.Fatalf("got (%d, %q), want (2, only the before refusal)", rc, errOut.String())
		}
	})
}

func TestDiffUsage(t *testing.T) {
	var out bytes.Buffer
	diffUsage(&out)
	text := out.String()

	t.Run("it opens with the invocation line naming every flag the subcommand takes", func(t *testing.T) {
		want := "usage: ocagent diff <before> <after> [--label-before <text>] [--label-after <text>]\n"
		if !strings.HasPrefix(text, want) {
			t.Fatalf("usage starts %q, want it to start %q", text[:min(len(text), len(want))], want)
		}
	})

	t.Run("the example attachment id it teaches is one sideRefusal actually accepts", func(t *testing.T) {
		if !strings.Contains(text, "att-0123456789ab") {
			t.Fatal("the usage no longer shows an example attachment id")
		}
		if msg := sideRefusal("att-0123456789ab", "before"); msg != "" {
			t.Fatalf("the id the usage teaches is refused: %s", msg)
		}
	})

	t.Run("every <at> spelling it teaches is one sideRefusal actually accepts", func(t *testing.T) {
		if !strings.Contains(text, "doc:<kind>/<key>/<at>/<field>") {
			t.Fatal("the usage no longer shows the document address form")
		}
		for _, at := range []string{"current", "seed"} {
			if !strings.Contains(text, at) {
				t.Fatalf("the usage no longer names the <at> value %q", at)
			}
			if msg := sideRefusal("doc:task/T-1/"+at+"/body", "before"); msg != "" {
				t.Fatalf("the <at> the usage teaches is refused: %s", msg)
			}
		}
	})
}
