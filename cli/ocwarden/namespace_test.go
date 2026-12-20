package main

import "testing"

func TestNamespaceFromEnv(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		want    string
		wantErr string
	}{
		{"unset is the main instance", "", "", ""},
		{"lowercase word", "lab", "lab", ""},
		{"digits and dashes", "a-b-9", "a-b-9", ""},
		{"sixteen characters is the limit", "abcdefghijklmnop", "abcdefghijklmnop", ""},
		{"seventeen characters", "abcdefghijklmnopq", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "abcdefghijklmnopq"`},
		{"uppercase", "Lab", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "Lab"`},
		{"underscore", "la_b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "la_b"`},
		{"dot", "la.b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "la.b"`},
		{"slash", "a/b", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: "a/b"`},
		{"whitespace only", " ", "", `OC_NAMESPACE must match [a-z0-9-]{1,16}, got: " "`},
	}
	for _, c := range cases {
		env := func(k string) string {
			if k == "OC_NAMESPACE" {
				return c.raw
			}
			return ""
		}
		got, err := namespaceFromEnv(env)
		if got != c.want {
			t.Errorf("%s: namespace = %q, want %q", c.name, got, c.want)
		}
		switch {
		case c.wantErr == "" && err != nil:
			t.Errorf("%s: err = %v, want nil", c.name, err)
		case c.wantErr != "" && (err == nil || err.Error() != c.wantErr):
			t.Errorf("%s: err = %v, want %q", c.name, err, c.wantErr)
		}
	}
}
