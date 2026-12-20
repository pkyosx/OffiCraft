package shared

import "strings"

// TmuxSocket is the main instance's socket; a member whose launch env names no
// socket falls back to it.
const TmuxSocket = "officraft"

// The server composes the owner's attach command from these, so it must name
// the session ocwarden spawned.
const MemberSessionPrefix = "member-"

func TmuxSocketFor(ns string) string {
	if ns == "" {
		return TmuxSocket
	}
	return TmuxSocket + "-" + ns
}

func MemberSessionName(memberID string) string {
	return MemberSessionPrefix + strings.ToLower(memberID)
}
