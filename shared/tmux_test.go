package shared

import "testing"

func TestTmuxSocketFor(t *testing.T) {
	for _, tc := range []struct {
		ns   string
		want string
	}{
		{ns: "", want: "officraft"},
		{ns: "lab", want: "officraft-lab"},
	} {
		if got := TmuxSocketFor(tc.ns); got != tc.want {
			t.Errorf("TmuxSocketFor(%q) = %q, want %q", tc.ns, got, tc.want)
		}
	}
}

func TestMemberSessionName(t *testing.T) {
	for _, tc := range []struct {
		id   string
		want string
	}{
		{id: "m-1a2b", want: "member-m-1a2b"},
		{id: "M-1A2B", want: "member-m-1a2b"},
		{id: "ow-353608cd64f5", want: "member-ow-353608cd64f5"},
	} {
		if got := MemberSessionName(tc.id); got != tc.want {
			t.Errorf("MemberSessionName(%q) = %q, want %q", tc.id, got, tc.want)
		}
	}
}
