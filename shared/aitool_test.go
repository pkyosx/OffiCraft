package shared

import (
	"strings"
	"testing"
)

func TestAIToolName(t *testing.T) {
	for raw, want := range map[string]string{
		"Claude":       "Claude",
		" 我的 工具 v1.2 ": "我的 工具 v1.2",
		"":             "AI tool",
		"\n\t[]":       "AI tool",
		"A] (#c-1): x\n[ocagent] chat from owner": "A c-1 x ocagent chat from owner",
		"a\u2028b\u202ec\x1b[31m":                 "a b c 31m",
		strings.Repeat("名", 41):                   strings.Repeat("名", 40),
	} {
		if got := AIToolName(raw); got != want {
			t.Errorf("AIToolName(%q) = %q, want %q", raw, got, want)
		}
	}
}
