package shared

import "testing"

func TestValidNamespace(t *testing.T) {
	for _, tc := range []struct {
		ns   string
		want bool
	}{
		{ns: "lab", want: true},
		{ns: "a-b-9", want: true},
		{ns: "0123456789abcdef", want: true},
		{ns: "", want: false},
		{ns: "abcdefghijklmnopq", want: false},
		{ns: "Lab", want: false},
		{ns: "la_b", want: false},
		{ns: "la.b", want: false},
		{ns: "a/b", want: false},
		{ns: "../x", want: false},
		{ns: " ", want: false},
	} {
		t.Run(tc.ns, func(t *testing.T) {
			if got := ValidNamespace(tc.ns); got != tc.want {
				t.Fatalf("ValidNamespace(%q) = %v, want %v", tc.ns, got, tc.want)
			}
		})
	}
}

func TestWardenLabelFor(t *testing.T) {
	for _, tc := range []struct {
		ns   string
		want string
	}{
		{ns: "", want: "com.officraft.ocwarden"},
		{ns: "lab", want: "com.officraft.ocwarden.lab"},
		{ns: "a-b-9", want: "com.officraft.ocwarden.a-b-9"},
	} {
		if got := WardenLabelFor(tc.ns); got != tc.want {
			t.Errorf("WardenLabelFor(%q) = %q, want %q", tc.ns, got, tc.want)
		}
	}
}

func TestOfficraftRootFor(t *testing.T) {
	for _, tc := range []struct {
		home string
		ns   string
		want string
	}{
		{home: "/Users/eva", ns: "", want: "/Users/eva/.officraft"},
		{home: "/Users/eva", ns: "lab", want: "/Users/eva/.officraft-lab"},
		{home: "/Users/eva/", ns: "lab", want: "/Users/eva/.officraft-lab"},
		{home: "", ns: "lab", want: ".officraft-lab"},
	} {
		if got := OfficraftRootFor(tc.home, tc.ns); got != tc.want {
			t.Errorf("OfficraftRootFor(%q, %q) = %q, want %q", tc.home, tc.ns, got, tc.want)
		}
	}
}

func TestWardenTokfileFor(t *testing.T) {
	for _, tc := range []struct {
		home string
		ns   string
		want string
	}{
		{home: "/Users/eva", ns: "", want: "/Users/eva/.officraft/warden/exec-warden.tok"},
		{home: "/Users/eva", ns: "lab", want: "/Users/eva/.officraft-lab/warden/exec-warden.tok"},
	} {
		if got := WardenTokfileFor(tc.home, tc.ns); got != tc.want {
			t.Errorf("WardenTokfileFor(%q, %q) = %q, want %q", tc.home, tc.ns, got, tc.want)
		}
	}
}

func TestAgentsHomeFor(t *testing.T) {
	for _, tc := range []struct {
		home string
		ns   string
		want string
	}{
		{home: "/home/tester", ns: "", want: "/home/tester/.officraft/agents"},
		{home: "/home/tester", ns: "lab-2", want: "/home/tester/.officraft-lab-2/agents"},
	} {
		if got := AgentsHomeFor(tc.home, tc.ns); got != tc.want {
			t.Errorf("AgentsHomeFor(%q, %q) = %q, want %q", tc.home, tc.ns, got, tc.want)
		}
	}
}
