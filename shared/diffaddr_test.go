package shared

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

// The same table the cockpit's diffLink.mirror.test.ts reads. A missing or
// unreadable table fails: a guard that skips when it cannot find its table
// checks nothing.
const diffSideTable = "../bin/tests/fixtures/diff-side-addresses.tsv"

func TestParseDiffSideAgainstTheTable(t *testing.T) {
	text, err := os.ReadFile(diffSideTable)
	if err != nil {
		t.Fatal(err)
	}
	rows := 0
	for i, line := range strings.Split(string(text), "\n") {
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, "#") {
			continue
		}
		cells := strings.Split(line, "\t")
		if len(cells) != 3 {
			t.Fatalf("%s:%d: expected 3 tab-separated cells, got %d", diffSideTable, i+1, len(cells))
		}
		verdict := cells[1]
		if verdict != "ok" && verdict != "bad" {
			t.Fatalf("%s:%d: verdict must be ok|bad, got %q", diffSideTable, i+1, verdict)
		}
		address := strings.ReplaceAll(cells[0], "<space>", " ")
		rows++
		_, refusal := ParseDiffSide(address)
		if got := refusal == nil; got != (verdict == "ok") {
			t.Errorf("%s:%d: ParseDiffSide(%q) accepted = %v, table says %s (%s)",
				diffSideTable, i+1, address, got, verdict, cells[2])
		}
	}
	if rows < 20 {
		t.Fatalf("%s has %d rows; a table that parsed to nothing checks nothing", diffSideTable, rows)
	}
}

func TestParseDiffSide(t *testing.T) {
	for _, tc := range []struct {
		raw     string
		want    DiffSide
		refusal *DiffSideRefusal
	}{
		{raw: "att-0123456789ab", want: DiffSide{Raw: "att-0123456789ab", AttachmentID: "att-0123456789ab"}},
		{raw: "doc:role/assistant/42/definition-md", want: DiffSide{
			Raw: "doc:role/assistant/42/definition-md",
			Doc: &DiffDocAddress{Kind: "role", Key: "assistant", At: "42", Field: "definition-md"},
		}},
		{raw: "   ", refusal: &DiffSideRefusal{Fault: DiffSideBlank}},
		{raw: "./before.md", refusal: &DiffSideRefusal{Fault: DiffSideNotAddress}},
		{raw: "doc:a/b/current", refusal: &DiffSideRefusal{Fault: DiffSideSegmentCount}},
		{raw: "doc:/b/current/f", refusal: &DiffSideRefusal{Fault: DiffSidePartEmpty, Part: "kind"}},
		{raw: "doc:a/../current/f", refusal: &DiffSideRefusal{Fault: DiffSidePartUnusable, Part: "key", Value: ".."}},
		{raw: "doc:a/b/current/te xt", refusal: &DiffSideRefusal{Fault: DiffSidePartUnusable, Part: "field", Value: "te xt"}},
		// The parts are judged before <at>, so a side with both wrong names the part.
		{raw: "doc:a/b/latest/", refusal: &DiffSideRefusal{Fault: DiffSidePartEmpty, Part: "field"}},
		{raw: "doc:a/b//f", refusal: &DiffSideRefusal{Fault: DiffSideAtUnknown, Value: ""}},
		{raw: "doc:a/b/042/f", refusal: &DiffSideRefusal{Fault: DiffSideAtUnknown, Value: "042"}},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got, refusal := ParseDiffSide(tc.raw)
			if !reflect.DeepEqual(got, tc.want) || !reflect.DeepEqual(refusal, tc.refusal) {
				t.Fatalf("ParseDiffSide(%q) = %#v, %#v; want %#v, %#v", tc.raw, got, refusal, tc.want, tc.refusal)
			}
		})
	}
}

func TestDiffPageQuery(t *testing.T) {
	for _, tc := range []struct {
		name                                        string
		before, after, labelBefore, labelAfter, sig string
		want                                        string
	}{
		{"no labels sends only the two sides", "att-0123456789ab", "att-ba9876543210", "", "", "",
			"after=att-ba9876543210&before=att-0123456789ab"},
		{"labels and sig ride along", "att-0123456789ab", "att-ba9876543210", "Old", "New", "s",
			"after=att-ba9876543210&before=att-0123456789ab&label_after=New&label_before=Old&sig=s"},
		{"non-ASCII labels and a sig with URL metacharacters are encoded",
			"att-0123456789ab", "doc:global_context/global/current/text", "初始 版本", "現在", "sig/+=",
			"after=doc%3Aglobal_context%2Fglobal%2Fcurrent%2Ftext&before=att-0123456789ab&label_after=%E7%8F%BE%E5%9C%A8&label_before=%E5%88%9D%E5%A7%8B+%E7%89%88%E6%9C%AC&sig=sig%2F%2B%3D"},
		{"an empty label is left out rather than sent blank", "att-0123456789ab", "att-ba9876543210",
			"Old", "", "", "after=att-ba9876543210&before=att-0123456789ab&label_before=Old"},
		{"a document address is percent-encoded", "doc:task/T-1/seed/body", "doc:task/T-1/current/body",
			"", "", "", "after=doc%3Atask%2FT-1%2Fcurrent%2Fbody&before=doc%3Atask%2FT-1%2Fseed%2Fbody"},
		{"a label with a space and an ampersand is escaped", "att-0123456789ab", "att-ba9876543210",
			"a b&c", "", "", "after=att-ba9876543210&before=att-0123456789ab&label_before=a+b%26c"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := DiffPageQuery(tc.before, tc.after, tc.labelBefore, tc.labelAfter, tc.sig); got != tc.want {
				t.Fatalf("DiffPageQuery = %q, want %q", got, tc.want)
			}
		})
	}
}
