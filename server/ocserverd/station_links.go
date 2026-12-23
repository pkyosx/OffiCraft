package main

import (
	"html"
	"net/url"
	"strings"
	"unicode"
)

// stationLinksAsText rewrites a card's Markdown for a reader who has no account
// here: a link into this station keeps its text and loses its address. A bare
// station URL becomes a code span, which renders as text and is never linked.
// Links to other sites and everything inside code are left as written.
//
// ⚠️ What counts as code and as a link follows the renderer that shows the
// result, frontend/src/components/Markdown.tsx, not CommonMark: a link this
// file takes for code would stay clickable.
func stationLinksAsText(body, baseURL string) string {
	var l stationLinks
	if base, err := url.Parse(baseURL); err == nil {
		l.host = hostWithoutDefaultPort(base)
	}
	var out, text strings.Builder
	flush := func() {
		out.WriteString(l.inline(text.String()))
		text.Reset()
	}
	inFence := false
	for _, line := range strings.SplitAfter(body, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			flush()
			inFence = !inFence
			out.WriteString(line)
			continue
		}
		if inFence {
			out.WriteString(line)
			continue
		}
		text.WriteString(line)
		if strings.TrimSpace(line) == "" {
			flush()
		}
	}
	flush()
	return out.String()
}

type stationLinks struct{ host string }

func (l stationLinks) inline(s string) string {
	var out strings.Builder
	for i := 0; i < len(s); {
		rest := s[i:]
		switch {
		case strings.HasPrefix(rest, "\\`") || strings.HasPrefix(rest, "\\\\"):
			out.WriteString(rest[:2])
			i += 2
		case s[i] == '`':
			n := codeSpanLength(rest)
			out.WriteString(rest[:n])
			i += n
		case s[i] == '[' || strings.HasPrefix(rest, "!["):
			n, replacement := l.link(rest)
			out.WriteString(replacement)
			i += n
		case s[i] == '<':
			n := 1
			if end := strings.IndexAny(rest, "> \t\n"); end > 0 && rest[end] == '>' && l.isBareStationURL(rest[1:end]) {
				n = end + 1
				out.WriteString("`" + rest[1:end] + "`")
			} else {
				out.WriteByte('<')
			}
			i += n
		default:
			if n := bareURLLength(rest); n > 0 {
				if l.isBareStationURL(rest[:n]) {
					out.WriteString("`" + rest[:n] + "`")
				} else {
					out.WriteString(rest[:n])
				}
				i += n
				continue
			}
			out.WriteByte(s[i])
			i++
		}
	}
	return out.String()
}

// link reads one "[text](address)" or "![alt](address)" at the start of s and
// answers how much of s it took and what stands there now.
func (l stationLinks) link(s string) (int, string) {
	open := strings.IndexByte(s, '[')
	end := closingBracket(s, open)
	if end < 0 {
		return open + 1, s[:open+1]
	}
	text := l.inline(s[open+1 : end])
	if !strings.HasPrefix(s[end+1:], "(") {
		return end + 1, s[:open+1] + text + "]"
	}
	address, n := linkAddress(s[end+1:])
	if n == 0 {
		return end + 1, s[:open+1] + text + "]"
	}
	if l.isStation(address) {
		return end + 1 + n, text
	}
	return end + 1 + n, s[:open+1] + text + s[end:end+1+n]
}

func closingBracket(s string, open int) int {
	depth := 0
	for i := open; i >= 0 && i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '[':
			depth++
		case ']':
			if depth--; depth == 0 {
				return i
			}
		}
	}
	return -1
}

// linkAddress reads "(address "title")" at the start of s; n is 0 when it never
// closes.
func linkAddress(s string) (address string, n int) {
	n = strings.IndexByte(s, ')') + 1
	depth := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '(' {
			depth++
		} else if s[i] == ')' {
			if depth--; depth == 0 {
				n = i + 1
				break
			}
		}
	}
	if n == 0 {
		return "", 0
	}
	inner := strings.TrimSpace(s[1 : n-1])
	if end := strings.IndexByte(inner, '>'); end > 0 && inner[0] == '<' {
		return inner[1:end], n
	}
	if fields := strings.Fields(inner); len(fields) > 0 {
		return fields[0], n
	}
	return "", n
}

// codeSpanLength is the whole span at the start of s, or its backticks alone
// when the line ends first.
func codeSpanLength(s string) int {
	ticks := len(s) - len(strings.TrimLeft(s, "`"))
	for i := ticks; i < len(s) && s[i] != '\n'; {
		if s[i] != '`' {
			i++
			continue
		}
		run := len(s[i:]) - len(strings.TrimLeft(s[i:], "`"))
		i += run
		if run == ticks {
			return i
		}
	}
	return ticks
}

// The console also links a bare comparison address, "/diff?…", on its own.
func bareURLLength(s string) int {
	n := 0
	for _, prefix := range []string{"https://", "http://", "/diff?"} {
		if len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix) {
			n = len(prefix)
		}
	}
	if n == 0 {
		return 0
	}
	if end := strings.IndexFunc(s[n:], endsBareURL); end >= 0 {
		s = s[:n+end]
	}
	return len(strings.TrimRight(s, ".,;:!?)'"))
}

func endsBareURL(r rune) bool {
	return unicode.IsSpace(r) || strings.ContainsRune("<>`\"*[]（）「」『』【】。，、；：！？…", r)
}

func (l stationLinks) isBareStationURL(address string) bool {
	return bareURLLength(address) > 0 && l.isStation(address)
}

// isStation: an address with no host opens on this station, and members reach
// the station on its loopback address. One that cannot be read counts too.
func (l stationLinks) isStation(address string) bool {
	address = strings.Map(func(r rune) rune {
		if r <= ' ' || r == '\\' {
			return -1
		}
		return r
	}, html.UnescapeString(address))
	u, err := url.Parse(address)
	if err != nil {
		return true
	}
	if u.Host == "" {
		return u.Scheme == "" || u.Scheme == "http" || u.Scheme == "https"
	}
	return hostWithoutDefaultPort(u) == l.host || isLoopbackHost(u.Hostname())
}

func hostWithoutDefaultPort(u *url.URL) string {
	host := strings.ToLower(u.Host)
	if u.Scheme == "http" {
		return strings.TrimSuffix(host, ":80")
	}
	return strings.TrimSuffix(host, ":443")
}
