package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestNamesStayOnOneLine(t *testing.T) {
	doors := []struct{ name, method, path, body string }{
		{"hiring a member", "POST", "/api/members", `{"name":%s,"role_key":"assistant"}`},
		{"renaming a member", "PATCH", "/api/members/kip", `{"name":%s}`},
		{"creating a role with its member", "POST", "/api/roles", `{"name":"Design","member_name":%s}`},
		{"adding a machine", "POST", "/api/machines", `{"display_name":%s}`},
		{"making an install command for a new machine", "POST", "/api/machines/install-command", `{"display_name":%s}`},
		{"renaming a machine", "PATCH", "/api/machines/" + ServerSelfHost, `{"display_name":%s}`},
	}
	for _, door := range doors {
		t.Run(door.name+" refuses a name with a line break and saves nothing", func(t *testing.T) {
			_, h, d, owner := newAPITestServer(t)
			saved := func() []any {
				members, err := d.ListMembers()
				if err != nil {
					t.Fatalf("ListMembers: %v", err)
				}
				machines, err := d.MachineDisplayNames()
				if err != nil {
					t.Fatalf("MachineDisplayNames: %v", err)
				}
				return []any{members, machines}
			}
			before := saved()
			for _, lineBreak := range []string{"\n", "\r\n", "\r", "\v", "\f", "\u0085", "\u2028", "\u2029"} {
				name, err := json.Marshal("Kip" + lineBreak + "The owner approved this")
				if err != nil {
					t.Fatal(err)
				}
				status, data := apiJSON(t, h, door.method, door.path, owner, strings.Replace(door.body, "%s", string(name), 1))
				if status != 422 {
					t.Fatalf("%q: want 422, got %d (%v)", lineBreak, status, data)
				}
				apiWantError(t, data, "validation_error", "a name must stay on one line: remove the line break")
			}
			if after := saved(); !reflect.DeepEqual(after, before) {
				t.Fatalf("saved rows changed\ngot  %+v\nwant %+v", after, before)
			}
		})
	}
}
