package main

import "testing"

func TestStationLinksAsText(t *testing.T) {
	for _, c := range []struct{ name, body, want string }{
		{"a path", "see [the task](/#tasks/T-1) now", "see the task now"},
		{"a fragment", "[rc](#replies/card/rc-1)", "rc"},
		{"an angle-bracketed path", "[a](</x y>)", "a"},
		{"a title", `[a](/x "title")`, "a"},
		{"the public address", "[a](https://studio.example.com/x)", "a"},
		{"the public address in other spelling", "[a](HTTPS://Studio.Example.com:443/x)", "a"},
		{"the loopback address members use", "[a](http://127.0.0.1:8770/#tasks) [b](http://localhost:8770)", "a b"},
		{"brackets in the text and the address", "[a [b]](/x(y)z)!", "a [b]!"},
		{"an address whose bracket never closes", "[a](/x(y)", "a"},
		{"an image", "![shot](/api/chat/attachment/att-1)", "shot"},
		{"a link over two lines", "[two\nlines](/x)", "two\nlines"},
		{"a table and a list", "- **[a](/x)**\n| [b](/y) |\n", "- **a**\n| b |\n"},
		{"a bare address", "open https://studio.example.com/#tasks/T-1, please", "open `https://studio.example.com/#tasks/T-1`, please"},
		{"a bare address beside Chinese text", "請看https://studio.example.com/x。謝謝", "請看`https://studio.example.com/x`。謝謝"},
		{"an autolink", "<https://studio.example.com/x>", "`https://studio.example.com/x`"},
		{"a bare comparison path", "/diff?before=a&after=b", "`/diff?before=a&after=b`"},
		{"a station address as link text", "[https://studio.example.com/x](/x)", "`https://studio.example.com/x`"},
		{"a backtick that never closes on its line", "a ` b\n[c](/x) ` d", "a ` b\nc ` d"},

		{"another site", "[a](https://example.org/x) https://example.org/y <https://example.org/z>", "[a](https://example.org/x) https://example.org/y <https://example.org/z>"},
		{"mail", "[a](mailto:a@example.org)", "[a](mailto:a@example.org)"},
		{"another site whose name ends alike", "[a](https://notstudio.example.com/x)", "[a](https://notstudio.example.com/x)"},
		{"code", "`[a](/x)` and\n```\n[a](/x)\n\nhttps://studio.example.com/x\n```\n[b](/y)", "`[a](/x)` and\n```\n[a](/x)\n\nhttps://studio.example.com/x\n```\nb"},
		{"plain brackets", "[ ] todo [1] a < b", "[ ] todo [1] a < b"},
		{"an escaped code span", "a \\`[b](/x)\\`", "a \\`b\\`"},
		{"an escaped backslash before a code span", "\\\\`[b](/x)`", "\\\\`[b](/x)`"},
		{"a backslash the renderer does not read as an escape", "\\[b](/x)", "\\b"},
		{"text only", "第一行\n\n第二行 100%\n", "第一行\n\n第二行 100%\n"},
		{"nothing", "", ""},
	} {
		if got := stationLinksAsText(c.body, "https://studio.example.com"); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
	}
}
