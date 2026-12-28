package shared

import (
	"regexp"
	"strings"
)

// ViaMCPMetaKey marks an owner message that came through an AI tool; its value
// is the tool's name. Only the server's /mcp writes it.
const ViaMCPMetaKey = "via_mcp"

const aiToolNameMaxRunes = 40

var aiToolNameDrop = regexp.MustCompile(`[^\p{L}\p{M}\p{N} ._+&'-]+`)

// AIToolName makes the name a tool or the owner chose safe to print inside a line
// members read as OffiCraft's own: a line break, bracket or "#" in it could pass
// for another event or message id.
func AIToolName(raw string) string {
	name := strings.Join(strings.Fields(aiToolNameDrop.ReplaceAllString(raw, " ")), " ")
	if r := []rune(name); len(r) > aiToolNameMaxRunes {
		name = strings.TrimSpace(string(r[:aiToolNameMaxRunes]))
	}
	if name == "" {
		return "AI tool"
	}
	return name
}
