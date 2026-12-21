package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"shared"
)

// Owner ruling 2026-09-03: diff never uploads — do not make it accept file paths.

// A padded address is refused rather than trimmed: the server cannot resolve
// it either, and the plain link would carry it unchecked.
func sideRefusal(arg, which string) string {
	_, refusal := shared.ParseDiffSide(arg)
	if refusal == nil {
		return ""
	}
	switch refusal.Fault {
	case shared.DiffSideBlank, shared.DiffSideNotAddress:
		if looksLikeAPath(arg) {
			return fmt.Sprintf("the %s side %q is a file path, and diff does not upload files.\n"+
				"  Put the file in the store first, then pass the id it prints:\n"+
				"      ocagent upload %s          → prints an id like att-0123456789ab\n"+
				"      ocagent diff <before id> <after id>\n"+
				"  If what you want to compare is already in the system (a task artifact, an\n"+
				"  attachment someone sent you), you already have its id — no upload needed.\n"+
				"  A side is a stored attachment id (att-…) or doc:<kind>/<key>/<at>/<field>.",
				which, arg, arg)
		}
		return fmt.Sprintf("the %s side %q is neither a stored attachment id "+
			"(att- plus 12 hex digits, what `ocagent upload` prints) nor a document address "+
			"(doc:<kind>/<key>/<at>/<field>).", which, arg)
	case shared.DiffSideSegmentCount:
		return fmt.Sprintf("%q is not a document address — it is "+
			"doc:<kind>/<key>/<at>/<field>, where <at> is current, seed or a version id.", arg)
	case shared.DiffSidePartEmpty:
		return fmt.Sprintf("%q leaves its %s empty.", arg, refusal.Part)
	case shared.DiffSidePartUnusable:
		return fmt.Sprintf("%q has a %s that is not a usable address segment: %q", arg, refusal.Part, refusal.Value)
	default:
		return fmt.Sprintf("%q has an <at> of %q — it must be %s, %s, "+
			"or a version id from list_document_history.", arg, refusal.Value, shared.DiffAtCurrent, shared.DiffAtSeed)
	}
}

func looksLikeAPath(arg string) bool {
	if strings.ContainsAny(arg, `/\`) || strings.HasPrefix(arg, "~") {
		return true
	}
	if filepath.Ext(arg) != "" {
		return true
	}
	_, err := os.Stat(arg)
	return err == nil
}

// OC_BASE CLASSIFICATION: EXEMPT. The link is a host-less path: a station-local
// member's OC_BASE is loopback, so a link built on it opens only for that
// member — do not prefix it with cfg.Base.
func cmdDiff(before, after, labelBefore, labelAfter string, out, errOut io.Writer) int {
	for _, side := range []struct{ arg, which string }{{before, "before"}, {after, "after"}} {
		if msg := sideRefusal(side.arg, side.which); msg != "" {
			fmt.Fprintf(errOut, "[ocagent] diff: %s\n", msg)
			return 2
		}
	}
	fmt.Fprintln(out, shared.DiffPagePath+"?"+
		shared.DiffPageQuery(before, after, strings.TrimSpace(labelBefore), strings.TrimSpace(labelAfter), ""))
	return 0
}

// This usage text is the single authority on parameters and side spelling:
// seeds/system_interaction.md deliberately defers here instead of repeating it.
func diffUsage(w io.Writer) {
	fmt.Fprint(w, `usage: ocagent diff <before> <after> [--label-before <text>] [--label-after <text>]

Prints a link to the before/after compare screen for those two things. Paste it
to whoever needs to see the difference. Nothing is stored and nothing is uploaded.

The link is a host-less path (/diff?...): paste it as printed, it opens on
whatever station address the reader is using. Do not prefix it with OC_BASE or
any host. It needs no OC_BASE at all. The reader must be signed in to this
station; a link for someone with no account is made only by the Owner, with
the compare screen's share button.

Each side must ALREADY have an address, in one of two forms:

  att-0123456789ab               a stored attachment id — what `+"`ocagent upload`"+`
                                 prints, and what a task artifact or an
                                 attachment someone sent you already is.

  doc:<kind>/<key>/<at>/<field>  one field of a system document.
                                   <kind>/<key>  the same two `+"`list_document_history`"+` takes
                                   <at>          current (the live content) | seed (the
                                                 shipped default) | a version id from
                                                 `+"`list_document_history`"+`
                                   <field>       the field name inside that version, also
                                                 from `+"`list_document_history`"+` (most
                                                 documents carry exactly one)

To compare a LOCAL FILE, put it in the store first and pass the id it prints:

  ocagent upload ./before.md          → att-…
  ocagent diff <before id> <after id>

--label-before / --label-after set that column's heading. A side with no label
gets the compare screen's own heading; do NOT label a doc: side, which the
screen already names in the reader's own language.

An address that no longer resolves is not an error here: the screen says that
side is gone and still draws the other one.

stdout: one line — the /diff?... path.
`)
}
