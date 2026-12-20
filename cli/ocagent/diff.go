package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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

func cmdDiff(
	client httpClient, cfg Config,
	before, after, labelBefore, labelAfter string, external bool,
	out, errOut io.Writer,
) int {
	for _, side := range []struct{ arg, which string }{{before, "before"}, {after, "after"}} {
		if msg := sideRefusal(side.arg, side.which); msg != "" {
			fmt.Fprintf(errOut, "[ocagent] diff: %s\n", msg)
			return 2
		}
	}
	// OC_BASE CLASSIFICATION: EXEMPT for the plain link, GUARDED (refuse, exit 3)
	// for --external. The plain link is a host-less path: a station-local
	// member's OC_BASE is loopback, so a link built on it opens only for that
	// member — do not prefix it with cfg.Base.
	if !external {
		fmt.Fprintln(out, shared.DiffPagePath+"?"+
			shared.DiffPageQuery(before, after, strings.TrimSpace(labelBefore), strings.TrimSpace(labelAfter), ""))
		return 0
	}
	if warnMissingBase(cfg, "diff", errOut) {
		return 3
	}
	return mintExternalDiffLink(client, cfg, before, after,
		strings.TrimSpace(labelBefore), strings.TrimSpace(labelAfter), out, errOut)
}

func mintExternalDiffLink(
	client httpClient, cfg Config, before, after, labelBefore, labelAfter string,
	out, errOut io.Writer,
) int {
	if cfg.Token == "" {
		fmt.Fprint(errOut, "[ocagent] diff: no OC_TOKEN configured — minting an external link is an authed call.\n")
		return 3
	}
	// bin/uplink-guard.py classifies callsites by shape: the route stays in a
	// variable so this reads as a bodyless GET, not a send.
	reqURL := cfg.Base + "/api/diff/share-link?" + shared.DiffPageQuery(before, after, labelBefore, labelAfter, "")
	req, err := http.NewRequest(http.MethodGet, reqURL, nil)
	if err != nil {
		fmt.Fprintf(errOut, "[ocagent] diff: bad request: %v\n", err)
		return 1
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.Token)

	resp, err := client.Do(req)
	if err != nil {
		fmt.Fprintf(errOut, "[ocagent] diff: request failed (network): %v\n", err)
		return 1
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	detail := strings.TrimSpace(string(raw))

	switch {
	case resp.StatusCode == http.StatusOK:
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		fmt.Fprintf(errOut, "[ocagent] diff: auth rejected (HTTP %d): %s\n", resp.StatusCode, detail)
		return 3
	case resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnprocessableEntity:
		fmt.Fprintf(errOut, "[ocagent] diff: server rejected the pair (HTTP %d): %s\n", resp.StatusCode, detail)
		return 4
	default:
		fmt.Fprintf(errOut, "[ocagent] diff: unexpected HTTP %d: %s\n", resp.StatusCode, detail)
		return 5
	}

	var minted struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(raw, &minted); err != nil || minted.URL == "" {
		fmt.Fprintf(errOut, "[ocagent] diff: 200 but unparseable link body: %s\n", detail)
		return 5
	}
	// The server returns a server-relative path (it cannot know which origin this
	// reader reaches it on); the caller absolutizes it.
	fmt.Fprintln(out, cfg.Base+minted.URL)
	return 0
}

// This usage text is the single authority on parameters and side spelling:
// seeds/system_interaction.md deliberately defers here instead of repeating it.
func diffUsage(w io.Writer) {
	fmt.Fprint(w, `usage: ocagent diff <before> <after> [--label-before <text>] [--label-after <text>] [--external]

Prints a link to the before/after compare screen for those two things. Paste it
to whoever needs to see the difference. Nothing is stored and nothing is uploaded.

The plain link is a host-less path (/diff?...): paste it as printed, it opens on
whatever station address the reader is using. Do not prefix it with OC_BASE or
any host. It needs no OC_BASE at all.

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

--external asks the server to mint a SIGNED link instead: it opens with no login
at all and has no expiry, and no single link can be withdrawn — the only thing
that ends one is removing the signing key it was minted under (Settings ›
Signing keys), which kills every link that key signed at once. Mint it only for
a reader who has no account on this station. It is a full URL built on OC_BASE,
so it refuses when OC_BASE is unset or malformed. Without it you get the plain
link, which any signed-in reader opens and which costs no request at all.

An address that no longer resolves is not an error here: the screen says that
side is gone and still draws the other one.

stdout: one line — the /diff?... path, or with --external the signed URL.
`)
}
