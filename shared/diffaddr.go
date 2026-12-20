package shared

// How one side of a comparison is spelled, and the names in the compare page's
// url. The station (server/ocserverd) refuses an unsayable side and resolves
// the rest; ocagent judges both sides before it prints a link or asks for one.
// The cockpit reads the same spelling in TypeScript (frontend/src/lib/
// diffLink.ts). bin/tests/fixtures/diff-side-addresses.tsv is the table both
// ParseDiffSide and the cockpit are tested against.
//
// An accepted address is SAYABLE, never a promise that it still resolves.

import (
	"net/url"
	"regexp"
	"strings"
)

// A link already pasted somewhere keeps these spellings, so a renamed one
// breaks every link minted before it.
const (
	DiffPagePath         = "/diff"
	DiffParamBefore      = "before"
	DiffParamAfter       = "after"
	DiffParamLabelBefore = "label_before"
	DiffParamLabelAfter  = "label_after"
	DiffParamSig         = "sig"
)

// DiffPageQuery leaves an empty label or sig out rather than sending it blank.
func DiffPageQuery(before, after, labelBefore, labelAfter, sig string) string {
	q := url.Values{DiffParamBefore: {before}, DiffParamAfter: {after}}
	for name, value := range map[string]string{
		DiffParamLabelBefore: labelBefore,
		DiffParamLabelAfter:  labelAfter,
		DiffParamSig:         sig,
	} {
		if value != "" {
			q.Set(name, value)
		}
	}
	return q.Encode()
}

const DiffDocSidePrefix = "doc:"

const (
	DiffAtCurrent = "current"
	DiffAtSeed    = "seed"
)

// Anchored on purpose: a prefix test accepted "att-/../../api/version", which a
// reader building a URL by concatenation lets the browser normalise into a
// different endpoint — the compare screen then draws an unrelated response as
// "before".
var diffAttachmentID = regexp.MustCompile(`^att-[0-9a-f]{12}$`)

// A CHARACTER SET because readers splice each part into a URL: excluding "/",
// "%", "?" and "#" removes the normalisation class outright. Deliberately NOT a
// list of known kinds — that would be a second enumeration that goes stale when
// a new editable document ships.
var diffAddrSegment = regexp.MustCompile(`^[A-Za-z0-9._:@+-]+$`)

// A revision id travels as its decimal spelling so `at` stays ONE string on a
// frozen wire, not a number-or-word union.
var diffAtRevision = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

// DiffDocAddress: At "current" is a LIVE pointer — the same link shows a
// different comparison later.
type DiffDocAddress struct {
	Kind  string
	Key   string
	At    string
	Field string
}

// DiffSide names exactly one of AttachmentID and Doc.
type DiffSide struct {
	Raw          string
	AttachmentID string
	Doc          *DiffDocAddress
}

// DiffSideFault says why a side is refused; each caller words it for its own
// reader.
type DiffSideFault int

const (
	DiffSideBlank        DiffSideFault = iota + 1 // empty or whitespace only
	DiffSideNotAddress                            // no doc: prefix and not an attachment id
	DiffSideSegmentCount                          // doc: but not four parts
	DiffSidePartEmpty                             // Part is kind, key or field
	DiffSidePartUnusable                          // Part is kind, key or field; Value is that part
	DiffSideAtUnknown                             // Value is the <at> given
)

type DiffSideRefusal struct {
	Fault DiffSideFault
	Part  string
	Value string
}

// ParseDiffSide matches the value AS GIVEN, never a trimmed copy: a padded
// address is one no reader can resolve. A refused side comes back zero.
func ParseDiffSide(raw string) (DiffSide, *DiffSideRefusal) {
	if strings.TrimSpace(raw) == "" {
		return DiffSide{}, &DiffSideRefusal{Fault: DiffSideBlank}
	}
	if !strings.HasPrefix(raw, DiffDocSidePrefix) {
		if !diffAttachmentID.MatchString(raw) {
			return DiffSide{}, &DiffSideRefusal{Fault: DiffSideNotAddress}
		}
		return DiffSide{Raw: raw, AttachmentID: raw}, nil
	}
	parts := strings.Split(strings.TrimPrefix(raw, DiffDocSidePrefix), "/")
	if len(parts) != 4 {
		return DiffSide{}, &DiffSideRefusal{Fault: DiffSideSegmentCount}
	}
	for _, p := range []struct {
		name  string
		value string
	}{{"kind", parts[0]}, {"key", parts[1]}, {"field", parts[3]}} {
		if p.value == "" {
			return DiffSide{}, &DiffSideRefusal{Fault: DiffSidePartEmpty, Part: p.name}
		}
		if p.value == "." || p.value == ".." || !diffAddrSegment.MatchString(p.value) {
			return DiffSide{}, &DiffSideRefusal{Fault: DiffSidePartUnusable, Part: p.name, Value: p.value}
		}
	}
	if at := parts[2]; at != DiffAtCurrent && at != DiffAtSeed && !diffAtRevision.MatchString(at) {
		return DiffSide{}, &DiffSideRefusal{Fault: DiffSideAtUnknown, Value: at}
	}
	return DiffSide{Raw: raw, Doc: &DiffDocAddress{
		Kind: parts[0], Key: parts[1], At: parts[2], Field: parts[3],
	}}, nil
}
