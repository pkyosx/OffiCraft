// API tests for task manual reads, writes, authorization and history.

package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTaskManualSopHistorySnapshot(t *testing.T) {
	for _, tt := range []struct {
		name   string
		manual TaskManual
		want   string
	}{
		{
			name:   "an empty SOP retains no revision",
			manual: TaskManual{SopMD: "", Purpose: "對客戶報價"},
			want:   "{}",
		},
		{
			name:   "a non-empty SOP is retained without the manual's other fields",
			manual: TaskManual{SopMD: "# SOP\n步驟一", Purpose: "對客戶報價"},
			want:   `{"sop_md":"# SOP\n步驟一"}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := taskManualSopHistorySnapshot(tt.manual)
			if err != nil {
				t.Fatalf("taskManualSopHistorySnapshot: %v", err)
			}
			if got != tt.want {
				t.Fatalf("snapshot = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestResolveTaskManual(t *testing.T) {
	t.Run("an existing type key returns the stored manual row", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		want := TaskManual{
			TypeKey:     "tm-quote",
			DisplayName: "報價",
			Purpose:     "對客戶報價",
			Fields:      `[{"name":"客戶","required":true,"is_key":true}]`,
			SopMD:       "# SOP\n步驟一",
			Assignee:    `{"kind":"staff","member_id":"kip"}`,
			UpdatedTS:   42.5,
		}
		if err := d.PutTaskManual(want); err != nil {
			t.Fatalf("PutTaskManual: %v", err)
		}

		got, err := api.resolveTaskManual("tm-quote")
		if err != nil {
			t.Fatalf("resolveTaskManual: %v", err)
		}
		if got == nil {
			t.Fatal("resolveTaskManual returned nil for an existing manual")
		}
		if *got != want {
			t.Fatalf("resolveTaskManual = %#v, want %#v", *got, want)
		}
	})

	t.Run("an unknown type key returns errNotFound without a row", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)

		got, err := api.resolveTaskManual("tm-ghost")
		if !errors.Is(err, errNotFound) {
			t.Fatalf("resolveTaskManual: want errNotFound, got %v", err)
		}
		if got != nil {
			t.Fatalf("resolveTaskManual returned %#v beside errNotFound", got)
		}
	})
}

func TestWriteTaskManual(t *testing.T) {
	t.Run("the read response contains the complete manual and its document measurements", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()

		api.writeTaskManual(rec, TaskManual{
			TypeKey:     "tm-quote",
			DisplayName: "報價",
			Purpose:     "對客戶報價",
			Fields:      `[{"name":"客戶","required":true,"is_key":true}]`,
			SopMD:       "# SOP\n步驟一",
			Assignee:    `{"kind":"staff","member_id":"kip"}`,
			UpdatedTS:   42.5,
		})

		if rec.Code != http.StatusOK {
			t.Fatalf("want 200, got %d", rec.Code)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/json" {
			t.Fatalf("Content-Type = %q, want %q", got, "application/json")
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "對客戶報價",
			"fields":           []any{map[string]any{"name": "客戶", "required": true, "is_key": true}},
			"sop_md":           "# SOP\n步驟一",
			"assignee":         map[string]any{"kind": "staff", "member_id": "kip"},
			"lore":             "",
			"lore_chars":       0,
			"sop_md_chars":     9,
			"sop_md_cap_chars": 37500,
			"updated_ts":       42.5,
			"is_seed":          false,
			"is_default":       false,
		})
	})

	t.Run("a corrupt stored fields document answers an internal error", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()

		api.writeTaskManual(rec, TaskManual{TypeKey: "tm-quote", Fields: "{not json"})

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("want 500, got %d", rec.Code)
		}
		apiWantError(t, apiTestDecodeJSONBody(t, rec), "internal_error",
			"internal error: task_manual fields: bad JSON: invalid character 'n' looking for beginning of object key string")
	})
}

func TestWriteTaskManualReceipt(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	manual := TaskManual{
		TypeKey:   "tm-quote",
		SopMD:     "# SOP\n步驟一",
		UpdatedTS: 42.5,
	}
	for _, tt := range []struct {
		name     string
		wroteSop bool
		want     map[string]any
	}{
		{
			name:     "a write that touched no document returns no document receipt",
			wroteSop: false,
			want: map[string]any{
				"type_key":   "tm-quote",
				"updated_ts": 42.5,
				"is_default": false,
				"is_seed":    false,
			},
		},
		{
			name:     "a SOP write returns the SOP size cap and hash",
			wroteSop: true,
			want: map[string]any{
				"type_key":         "tm-quote",
				"updated_ts":       42.5,
				"is_default":       false,
				"is_seed":          false,
				"sop_md_chars":     9,
				"sop_md_cap_chars": 37500,
				"sop_md_sha256":    "4463e39266c9a31c7dea3dc806c1567c97c34ed1d69af09aaedf4a302bc78aad",
			},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			api.writeTaskManualReceipt(rec, manual, tt.wroteSop)

			if rec.Code != http.StatusOK {
				t.Fatalf("want 200, got %d", rec.Code)
			}
			apiWantBody(t, apiTestDecodeJSONBody(t, rec), tt.want)
		})
	}
}

func TestValidateManualAssignee(t *testing.T) {
	for _, tt := range []struct {
		name     string
		assignee map[string]any
		want     string
	}{
		{name: "an empty object unsets the assignee", assignee: map[string]any{}, want: ""},
		{name: "a staff assignee with a member id is valid", assignee: map[string]any{
			"kind": "staff", "member_id": "kip",
		}, want: ""},
		{name: "a staff assignee without a member id is rejected", assignee: map[string]any{
			"kind": "staff",
		}, want: "assignee kind 'staff' requires a member_id"},
		{name: "an outsource assignee accepts every valid placement option", assignee: map[string]any{
			"kind": "outsource", "runtime": "codex", "effort": "xhigh", "copies": float64(0), "machine": "m-server-self",
		}, want: ""},
		{name: "an outsource assignee may omit optional placement options", assignee: map[string]any{
			"kind": "outsource",
		}, want: ""},
		{name: "an unsupported outsource runtime is rejected", assignee: map[string]any{
			"kind": "outsource", "runtime": "python",
		}, want: "assignee runtime must be 'claude' or 'codex'"},
		{name: "an unsupported outsource effort is rejected", assignee: map[string]any{
			"kind": "outsource", "effort": "urgent",
		}, want: "assignee effort must be one of low, medium, high, xhigh, max"},
		{name: "negative outsource copies are rejected", assignee: map[string]any{
			"kind": "outsource", "copies": float64(-1),
		}, want: "assignee copies must be a number >= 0 (0 = unlimited)"},
		{name: "a non-string outsource machine is rejected", assignee: map[string]any{
			"kind": "outsource", "machine": 42,
		}, want: "assignee machine must be a machine id"},
		{name: "the retired auto placement is rejected", assignee: map[string]any{
			"kind": "outsource", "machine": "auto",
		}, want: "assignee machine must be a machine id; \"auto\" is not a machine"},
		{name: "the retired member kind names its replacement", assignee: map[string]any{
			"kind": "member", "member_id": "kip", // kind-vocab-guard:legacy
		}, want: "assignee kind: task executor kind \"member\" was renamed to \"staff\" (T-101); the closed set is {\"staff\", \"outsource\"}"},
		{name: "an unknown assignee kind is rejected", assignee: map[string]any{
			"kind": "warden",
		}, want: "assignee kind: task executor kind \"warden\" not in {\"staff\", \"outsource\"}"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := validateManualAssignee(tt.assignee); got != tt.want {
				t.Fatalf("validateManualAssignee(%#v) = %q, want %q", tt.assignee, got, tt.want)
			}
		})
	}
}

func TestResolveManualAssigneeMachine(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)

	for _, tt := range []struct {
		name     string
		assignee map[string]any
		want     bool
	}{
		{name: "a staff assignee does not resolve a machine", assignee: map[string]any{
			"kind": "staff", "machine": "m-ghost",
		}, want: true},
		{name: "an outsource assignee without a machine remains valid", assignee: map[string]any{
			"kind": "outsource",
		}, want: true},
		{name: "an outsource assignee on a live machine resolves", assignee: map[string]any{
			"kind": "outsource", "machine": ServerSelfHost,
		}, want: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			if got := api.resolveManualAssigneeMachine(rec, tt.assignee); got != tt.want {
				t.Fatalf("resolveManualAssigneeMachine(%#v) = %v, want %v", tt.assignee, got, tt.want)
			}
			if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
				t.Fatalf("valid assignee wrote status %d and body %q", rec.Code, rec.Body.String())
			}
		})
	}

	t.Run("an outsource assignee on an unknown machine answers not found", func(t *testing.T) {
		rec := httptest.NewRecorder()

		if got := api.resolveManualAssigneeMachine(rec, map[string]any{
			"kind": "outsource", "machine": "m-ghost",
		}); got {
			t.Fatal("resolveManualAssigneeMachine returned true for an unknown machine")
		}
		if rec.Code != http.StatusNotFound {
			t.Fatalf("want 404, got %d", rec.Code)
		}
		apiWantError(t, apiTestDecodeJSONBody(t, rec), "not_found", "machine 'm-ghost' not found")
	})
}

func apiTestCreateTaskManual(t *testing.T, h http.Handler, token, body string) string {
	t.Helper()
	status, data := apiJSON(t, h, "POST", "/api/task-manuals", token, body)
	if status != 200 {
		t.Fatalf("create task manual: %d %v", status, data)
	}
	typeKey, _ := data["type_key"].(string)
	if typeKey == "" {
		t.Fatalf("create task manual must answer a type_key: %v", data)
	}
	return typeKey
}

func apiTestWantTaskManual(t *testing.T, h http.Handler, token, typeKey string, want map[string]any) {
	t.Helper()
	// The read face gained a separate lore field. Keep every existing exact
	// manual expectation explicit about its empty default without duplicating
	// the two fields in every scenario table.
	if _, ok := want["lore"]; !ok {
		want["lore"] = ""
	}
	if _, ok := want["lore_chars"]; !ok {
		want["lore_chars"] = 0
	}
	if _, ok := want["is_seed"]; !ok {
		want["is_seed"] = false
	}
	if _, ok := want["is_default"]; !ok {
		want["is_default"] = false
	}
	status, data := apiJSON(t, h, "GET", "/api/task-manuals/"+typeKey, token, "")
	if status != 200 {
		t.Fatalf("read back %s: %d %v", typeKey, status, data)
	}
	apiWantBody(t, data, want)
}

func apiTestTaskManualList(t *testing.T, h http.Handler, token string) []any {
	t.Helper()
	rec := apiRequest(t, h, "GET", "/api/task-manuals", token, "")
	if rec.Code != 200 {
		t.Fatalf("list task manuals: %d %s", rec.Code, rec.Body.String())
	}
	var got []any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("non-JSON body: %s", rec.Body.String())
	}
	return got
}

// Every station lists its built-in manuals; the SOP sizes are the rune counts
// of seeds/task_manual_<type_key>.md.
func apiTestBuiltinTaskManualRows(capChars int) []any {
	return []any{
		map[string]any{
			"type_key":         "builtin-remote-access",
			"display_name":     "Allow remote connections",
			"purpose":          "Help the Owner turn on or adjust remote connections so a phone or another computer can reach the console at an HTTPS URL — including turning it on for the first time, and later changing the forwarding method or the URL.",
			"fields":           []any{},
			"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
			"sop_md_chars":     22717,
			"sop_md_cap_chars": capChars,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		},
		map[string]any{
			"type_key":         "builtin-disk-cleanup",
			"display_name":     "Clean up disk space",
			"purpose":          "Free disk space that OffiCraft uses on one machine by deleting data that is no longer needed.",
			"fields":           []any{map[string]any{"name": "machine", "required": true, "is_key": true}},
			"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
			"sop_md_chars":     15544,
			"sop_md_cap_chars": capChars,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		},
		map[string]any{
			"type_key":         "builtin-role-design",
			"display_name":     "Create / edit role",
			"purpose":          "Create a new role, or adjust an existing role's Duty and Insight.",
			"fields":           []any{},
			"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
			"sop_md_chars":     9061,
			"sop_md_cap_chars": capChars,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		},
		map[string]any{
			"type_key":         "builtin-task-manual-design",
			"display_name":     "Create / edit task manual",
			"purpose":          "Create a new task manual, or adjust an existing task manual's content and assigned member.",
			"fields":           []any{map[string]any{"name": "manual_name", "required": true, "is_key": true}},
			"assignee":         map[string]any{},
			"sop_md_chars":     12337,
			"sop_md_cap_chars": capChars,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		},
		map[string]any{
			"type_key":         "builtin-lore-cleanup",
			"display_name":     "Tidy up lore",
			"purpose":          "Move the lore that members have collected for a scope (everyone, a member or a task manual) into the documents they always read, and retire what is no longer needed. One at a time: if a task of this kind is open, continue it instead of creating another.",
			"fields":           []any{},
			"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
			"sop_md_chars":     14897,
			"sop_md_cap_chars": capChars,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		},
	}
}

const (
	apiTestRoleDesignSopChars        = 9061
	apiTestRoleDesignSopSha256       = "92304673056702d6e4b57db8ae9f704342b3f5cd24820bc3b1a095d827694ae8"
	apiTestTaskManualDesignSopSha256 = "5c230a3b1edd760ff6262e72c1fa13e3c10d6b71b94b3c067172e8fc0c99004e"
)

// apiTestWantRoleDesignManual reads builtin-role-design back. The shipped SOP is
// asserted by size and hash rather than spelled out.
func apiTestWantRoleDesignManual(t *testing.T, h http.Handler, token string, want map[string]any) {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/task-manuals/builtin-role-design", token, "")
	if status != 200 {
		t.Fatalf("read back builtin-role-design: %d %v", status, data)
	}
	if want["sop_md"] == nil {
		sop, _ := data["sop_md"].(string)
		if sum := receiptSha256(sop); sum != apiTestRoleDesignSopSha256 {
			t.Fatalf("builtin-role-design sop_md sha256 = %s, want the shipped %s", sum, apiTestRoleDesignSopSha256)
		}
		want["sop_md"] = apiAnyString
	}
	apiWantBody(t, data, want)
}

func apiTestWantTaskManualDesign(t *testing.T, h http.Handler, token string, want map[string]any) {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/task-manuals/builtin-task-manual-design", token, "")
	if status != 200 {
		t.Fatalf("read back builtin-task-manual-design: %d %v", status, data)
	}
	sop, ok := data["sop_md"].(string)
	if !ok {
		t.Fatalf("builtin-task-manual-design sop_md is %T, want string", data["sop_md"])
	}
	if sum := receiptSha256(sop); sum != apiTestTaskManualDesignSopSha256 {
		t.Fatalf("builtin-task-manual-design sop_md sha256 = %s, want the shipped %s", sum, apiTestTaskManualDesignSopSha256)
	}
	want["sop_md"] = apiAnyString
	apiWantBody(t, data, want)
}

func apiTestRoleDesignSopVersions(t *testing.T, h http.Handler, token string) []any {
	t.Helper()
	rec := apiRequest(t, h, "GET", "/api/document-history/task_manual_sop/builtin-role-design", token, "")
	if rec.Code != 200 {
		t.Fatalf("list SOP history: %d %s", rec.Code, rec.Body.String())
	}
	var versions []any
	if err := json.Unmarshal(rec.Body.Bytes(), &versions); err != nil {
		t.Fatalf("non-JSON body: %s", rec.Body.String())
	}
	return versions
}

// apiTestShipBuiltinAssignee makes a built-in ship another assignee for one
// test: the outsource paths act only on an outsource assignee, and the shipped
// built-ins name a staff member.
func apiTestShipBuiltinAssignee(t *testing.T, typeKey string, assignee map[string]any) {
	t.Helper()
	for i := range builtinTaskManuals {
		if builtinTaskManuals[i].TypeKey != typeKey {
			continue
		}
		shipped := builtinTaskManuals[i].Assignee
		builtinTaskManuals[i].Assignee = assignee
		t.Cleanup(func() { builtinTaskManuals[i].Assignee = shipped })
		return
	}
	t.Fatalf("no built-in task manual %q", typeKey)
}

func apiTestShippedRoleDesignManual() map[string]any {
	return map[string]any{
		"type_key":         "builtin-role-design",
		"display_name":     "Create / edit role",
		"purpose":          "Create a new role, or adjust an existing role's Duty and Insight.",
		"fields":           []any{},
		"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
		"lore":             "",
		"lore_chars":       0,
		"sop_md_chars":     apiTestRoleDesignSopChars,
		"sop_md_cap_chars": 37500,
		"updated_ts":       apiAnyNumber,
		"is_seed":          true,
		"is_default":       true,
	}
}

func apiTestTaskManualFrame(seq int, typeKey, trigger string) map[string]any {
	return map[string]any{
		"seq":   seq,
		"topic": "task_manual",
		"op":    "patch",
		"data": map[string]any{
			"entity":  "task_manual",
			"key":     "owner::" + typeKey,
			"epoch":   seq,
			"deleted": false,
			"payload": nil,
		},
		"ts":      apiAnyNumber,
		"trigger": trigger,
	}
}

func TestHandleListTaskManualsApiTaskManualsGet(t *testing.T) {
	t.Run("a station that has minted no type lists only its unedited built-in manuals", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		got := apiTestTaskManualList(t, h, owner)
		apiWantValue(t, "body", any(got), any(apiTestBuiltinTaskManualRows(37500)))
		dashboard.wantFrames()
	})

	t.Run("an edited built-in is listed with its edit and is_default false until it is reset", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design", owner, `{"display_name":"角色設計","sop_md":"改寫"}`)

		// 角色設計 sorts after the English built-in names, so the edited row moves to the end.
		shipped := apiTestBuiltinTaskManualRows(37500)
		edited := []any{shipped[0], shipped[1], shipped[3], shipped[4], map[string]any{
			"type_key":         "builtin-role-design",
			"display_name":     "角色設計",
			"purpose":          "Create a new role, or adjust an existing role's Duty and Insight.",
			"fields":           []any{},
			"assignee":         map[string]any{"kind": "staff", "member_id": "mira"},
			"sop_md_chars":     2,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
			"is_seed":          true,
			"is_default":       false,
		}}
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(edited))

		apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", owner, "")
		reset := apiTestBuiltinTaskManualRows(37500)
		reset[2].(map[string]any)["updated_ts"] = apiAnyNumber
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(reset))
	})

	t.Run("every type is listed by display name carrying its document's size and cap but not the document", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-ship"}`)
		apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"purpose":"對客戶報價","sop_md":"# SOP\n步驟一"}`)
		dashboard := apiTestListen(t, api, "")

		got := apiTestTaskManualList(t, h, owner)
		apiWantValue(t, "body", any(got), any(append(apiTestBuiltinTaskManualRows(37500), []any{
			map[string]any{
				"type_key":         "tm-ship",
				"display_name":     "tm-ship",
				"purpose":          "",
				"fields":           []any{},
				"assignee":         map[string]any{},
				"sop_md_chars":     0,
				"sop_md_cap_chars": 37500,
				"updated_ts":       apiAnyNumber,
				"is_seed":          false,
				"is_default":       false,
			},
			map[string]any{
				"type_key":         "tm-quote",
				"display_name":     "報價",
				"purpose":          "對客戶報價",
				"fields":           []any{},
				"assignee":         map[string]any{},
				"sop_md_chars":     9,
				"sop_md_cap_chars": 37500,
				"updated_ts":       apiAnyNumber,
				"is_seed":          false,
				"is_default":       false,
			},
		}...)))
		dashboard.wantFrames()
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/task-manuals", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestHandleCreateTaskManualApiTaskManualsPost(t *testing.T) {
	t.Run("a legacy create naming a built-in type key answers 409 and leaves the built-in untouched", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent, `{"type_key":"builtin-role-design","display_name":"搶名"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "task manual 'builtin-role-design' already exists")
		dashboard.wantFrames()
		want := apiTestShippedRoleDesignManual()
		want["updated_ts"] = 0
		apiTestWantRoleDesignManual(t, h, owner, want)
	})

	t.Run("a create carrying only a display name mints the type key and fans the owner's manual delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent, `{"display_name":"報價"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":   apiAnyString,
			"updated_ts": apiAnyNumber,
			"is_default": false,
			"is_seed":    false,
		})
		typeKey, _ := data["type_key"].(string)
		dashboard.wantFrames(apiTestTaskManualFrame(1, typeKey, apiTestPlainAgentID))
		asker.wantFrames()
		apiTestWantTaskManual(t, h, owner, typeKey, map[string]any{
			"type_key":         typeKey,
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a legacy explicit type key is taken verbatim and doubles as the display name", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent, `{"type_key":"tm-quote"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":   "tm-quote",
			"updated_ts": apiAnyNumber,
			"is_default": false,
			"is_seed":    false,
		})
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "tm-quote",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
		dashboard.wantFrames(apiTestTaskManualFrame(1, "tm-quote", apiTestPlainAgentID))
	})

	t.Run("a second create of the same type key answers 409 and leaves the first one standing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent, `{"type_key":"tm-quote","display_name":"改名"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "task manual 'tm-quote' already exists")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a create naming neither a type key nor a display name answers 400 and mints nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent, `{}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "display_name must not be blank")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("an admin agent's assignee is stored on the new type", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")

		typeKey := apiTestCreateTaskManual(t, h, admin,
			`{"display_name":"派工","assignee":{"kind":"staff","member_id":"kip"}}`)
		apiTestWantTaskManual(t, h, owner, typeKey, map[string]any{
			"type_key":         typeKey,
			"display_name":     "派工",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{"kind": "staff", "member_id": "kip"},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a plain agent supplying an assignee answers 403 and mints nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", agent,
			`{"display_name":"派工","assignee":{"kind":"staff","member_id":"kip"}}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden",
			"assignee is owner/admin governance — a plain member may not set who executes a task type")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("an assignee spelled with the retired member kind answers 400 naming the rename", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", admin,
			`{"display_name":"派工","assignee":{"kind":"member","member_id":"kip"}}`) // kind-vocab-guard:legacy
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"assignee kind: task executor kind \"member\" was renamed to \"staff\" (T-101); the closed set is {\"staff\", \"outsource\"}")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("an outsource assignee pinned to a machine nobody onboarded answers 404 and mints nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", admin,
			`{"display_name":"派工","assignee":{"kind":"outsource","machine":"m-ghost"}}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "machine 'm-ghost' not found")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("an authenticated machine identity answers 403 because this row requires agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		machine := apiTestAgentToken(t, api, ServerSelfHost, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", machine, `{"display_name":"報價"}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals", "", `{"display_name":"報價"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": a type key taken after the handler read it answers 409 and leaves that manual standing", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, owner := newAPITestServerOn(t, d)
			agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
			dashboard := apiTestListen(t, api, "")
			hook.execAfterRead(t, path, "FROM task_manual WHERE type_key",
				`INSERT INTO task_manual (type_key, display_name, assignee, updated_ts)
				 VALUES ('tm-quote', '報價', '{}', 1700000000)`)

			status, data := windowJSON(t, h, "POST", "/api/task-manuals", agent,
				`{"type_key":"tm-quote","display_name":"改名"}`)

			hook.wantFiredOnce(t)
			if status != http.StatusConflict {
				t.Fatalf("want 409, got %d (%v)", status, data)
			}
			apiWantError(t, data, "conflict", "task manual 'tm-quote' already exists")
			dashboard.wantFrames()
			apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
				"type_key":         "tm-quote",
				"display_name":     "報價",
				"purpose":          "",
				"fields":           []any{},
				"sop_md":           "",
				"assignee":         map[string]any{},
				"sop_md_chars":     0,
				"sop_md_cap_chars": 37500,
				"updated_ts":       1700000000,
			})
		})
	}

	for _, shape := range windowDALShapes {
		t.Run(shape+": an assignee machine removed after the handler read it answers 404 and mints nothing", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			_, h, _, owner := newAPITestServerOn(t, d)
			hook.execAfterRead(t, path, "FROM member WHERE id",
				`UPDATE member SET roster_status = 'removed' WHERE id = ?`, ServerSelfHost)

			status, data := windowJSON(t, h, "POST", "/api/task-manuals", owner,
				`{"display_name":"報價","assignee":{"kind":"outsource","machine":"`+ServerSelfHost+`"}}`)

			hook.wantFiredOnce(t)
			if status != http.StatusNotFound {
				t.Fatalf("want 404, got %d (%v)", status, data)
			}
			apiWantError(t, data, "not_found", "machine '"+ServerSelfHost+"' not found")
			if n := windowCount(t, d, `SELECT COUNT(*) FROM task_manual WHERE display_name = '報價'`); n != 0 {
				t.Fatalf("%d manuals stored, want none", n)
			}
		})
	}
}

func TestHandleGetTaskManualApiTaskManualsTypeKeyGet(t *testing.T) {
	t.Run("unedited built-in manuals are served in full as their shipped versions", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		want := apiTestShippedRoleDesignManual()
		want["updated_ts"] = 0
		apiTestWantRoleDesignManual(t, h, agent, want)

		apiTestWantTaskManualDesign(t, h, agent, map[string]any{
			"type_key":     "builtin-task-manual-design",
			"display_name": "Create / edit task manual",
			"purpose":      "Create a new task manual, or adjust an existing task manual's content and assigned member.",
			"fields": []any{
				map[string]any{"name": "manual_name", "required": true, "is_key": true},
			},
			"assignee":         map[string]any{},
			"lore":             "",
			"lore_chars":       0,
			"sop_md_chars":     12337,
			"sop_md_cap_chars": 37500,
			"updated_ts":       0,
			"is_seed":          true,
			"is_default":       true,
		})
	})

	t.Run("a type is served in full with its document and its cap", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"purpose":"對客戶報價","sop_md":"# SOP\n步驟一","fields":[{"name":" 客戶 ","required":true,"is_key":true}]}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/task-manuals/tm-quote", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":     "tm-quote",
			"display_name": "報價",
			"purpose":      "對客戶報價",
			"fields": []any{
				map[string]any{"name": "客戶", "required": true, "is_key": true},
			},
			"sop_md":           "# SOP\n步驟一",
			"assignee":         map[string]any{},
			"lore":             "",
			"lore_chars":       0,
			"sop_md_chars":     9,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
			"is_seed":          false,
			"is_default":       false,
		})
		dashboard.wantFrames()
	})

	t.Run("an unknown type key answers 404", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/task-manuals/tm-ghost", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task manual 'tm-ghost' not found")
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/task-manuals/tm-quote", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestHandleUpdateTaskManualApiTaskManualsTypeKeyPost(t *testing.T) {
	t.Run("editing a built-in type overlays its shipped version and marks it no longer default", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design", agent, `{"purpose":"調整角色"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":   "builtin-role-design",
			"updated_ts": apiAnyNumber,
			"is_default": false,
			"is_seed":    true,
		})
		dashboard.wantFrames(apiTestTaskManualFrame(1, "builtin-role-design", apiTestPlainAgentID))
		want := apiTestShippedRoleDesignManual()
		want["purpose"] = "調整角色"
		want["is_default"] = false
		apiTestWantRoleDesignManual(t, h, owner, want)
	})

	t.Run("a partial edit changes only the fields it names and reports the document only when it wrote it", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"purpose":"對客戶報價","sop_md":"# SOP\n步驟一","fields":[{"name":" 客戶 ","required":true,"is_key":true}]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":         "tm-quote",
			"updated_ts":       apiAnyNumber,
			"is_default":       false,
			"is_seed":          false,
			"sop_md_chars":     9,
			"sop_md_cap_chars": 37500,
			"sop_md_sha256":    "4463e39266c9a31c7dea3dc806c1567c97c34ed1d69af09aaedf4a302bc78aad",
		})
		dashboard.wantFrames(apiTestTaskManualFrame(2, "tm-quote", apiTestPlainAgentID))
		asker.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":     "tm-quote",
			"display_name": "報價",
			"purpose":      "對客戶報價",
			"fields": []any{
				map[string]any{"name": "客戶", "required": true, "is_key": true},
			},
			"sop_md":           "# SOP\n步驟一",
			"assignee":         map[string]any{},
			"sop_md_chars":     9,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("an unknown body key answers 422 and writes nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent, `{"text":"覆蓋"}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "invalid request body: unknown field \"text\". This tool does not accept it.")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a blank field name answers 400 and leaves the whole partial edit unwritten", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"purpose":"對客戶報價","fields":[{"name":"  "}]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field name must not be blank")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("an identity-key field that is not required answers 400 and writes nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"fields":[{"name":"客戶","is_key":true}]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "identity-key field '客戶' must be required")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a plain agent supplying an assignee answers 403 and writes nothing", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"purpose":"對客戶報價","assignee":{"kind":"staff","member_id":"kip"}}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden",
			"assignee is owner/admin governance — a plain member may not set who executes a task type")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("an unknown type key answers 404", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-ghost", agent, `{"purpose":"對客戶報價"}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task manual 'tm-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated machine identity answers 403 because this row requires agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		machine := apiTestAgentToken(t, api, ServerSelfHost, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", machine, `{"purpose":"對客戶報價"}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", "", `{"purpose":"對客戶報價"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})
}

func TestHandleDeleteTaskManualApiTaskManualsTypeKeyDelete(t *testing.T) {
	t.Run("a built-in type answers 403 pointing at reset and stays listed", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/builtin-role-design", owner, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden",
			"task manual 'builtin-role-design' is built-in and cannot be deleted — reset it instead")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("a type nobody is running answers the delete receipt and fans the owner's manual delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		admin := apiTestAgentToken(t, api, "mira", "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-quote", admin, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"type_key": "tm-quote", "deleted": true})
		dashboard.wantFrames(apiTestTaskManualFrame(2, "tm-quote", "mira"))
		asker.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(apiTestBuiltinTaskManualRows(37500)))
	})

	t.Run("a type with owner suggested replies loses them with the manual, the owner gets both deltas, and another type keeps its list", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		admin := apiTestAgentToken(t, api, "mira", "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		taskManualSuggestedRepliesPut(t, h, owner, "tm-quote", "報價單已附")
		taskManualSuggestedRepliesPut(t, h, owner, "builtin-role-design", "照手冊")
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-quote", admin, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"type_key": "tm-quote", "deleted": true})
		dashboard.wantFrames(apiTestTaskManualFrame(4, "tm-quote", "mira"), taskManualSuggestedReplyFrame(5, "mira"))
		asker.wantFrames()
		taskManualSuggestedRepliesWantLists(t, h, owner,
			map[string]any{"type_key": "builtin-role-design", "replies": []any{"照手冊"}})
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		taskManualSuggestedRepliesWantLists(t, h, owner,
			map[string]any{"type_key": "builtin-role-design", "replies": []any{"照手冊"}})
	})

	t.Run("a type that still has an open task answers 409 and keeps the manual", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		admin := apiTestAgentToken(t, api, "mira", "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		if status, data := apiJSON(t, h, "POST", "/api/tasks", agent,
			`{"title":"報一張價","type_key":"tm-quote","executor_member_id":"kip"}`); status != 200 {
			t.Fatalf("create task: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-quote", admin, "")
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "task manual 'tm-quote' still has open tasks — close them first")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("an unknown type key answers 404", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-ghost", admin, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task manual 'tm-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-quote", agent, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "DELETE", "/api/task-manuals/tm-quote", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		apiWantValue(t, "body", any(apiTestTaskManualList(t, h, owner)), any(append(apiTestBuiltinTaskManualRows(37500), []any{
			map[string]any{
				"type_key":         "tm-quote",
				"display_name":     "報價",
				"purpose":          "",
				"fields":           []any{},
				"assignee":         map[string]any{},
				"sop_md_chars":     0,
				"sop_md_cap_chars": 37500,
				"updated_ts":       apiAnyNumber,
				"is_seed":          false,
				"is_default":       false,
			},
		}...)))
	})
}

func TestHandleResetTaskManualApiTaskManualsTypeKeyResetPost(t *testing.T) {
	shippedReceipt := map[string]any{
		"type_key":         "builtin-role-design",
		"updated_ts":       apiAnyNumber,
		"is_default":       true,
		"is_seed":          true,
		"sop_md_chars":     apiTestRoleDesignSopChars,
		"sop_md_cap_chars": 37500,
		"sop_md_sha256":    apiTestRoleDesignSopSha256,
	}

	t.Run("an edited built-in gets its shipped content and assignee back, keeps the edited SOP as a version, and fans the manual delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		if status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design", owner,
			`{"display_name":"角色","purpose":"改過","sop_md":"改寫","fields":[],"assignee":{"kind":"staff","member_id":"kip"}}`); status != 200 {
			t.Fatalf("edit: %d %v", status, data)
		}
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, shippedReceipt)
		dashboard.wantFrames(apiTestTaskManualFrame(2, "builtin-role-design", "owner"))
		apiTestWantRoleDesignManual(t, h, owner, apiTestShippedRoleDesignManual())

		versions := apiTestRoleDesignSopVersions(t, h, owner)
		apiWantValue(t, "versions", any(versions), any([]any{map[string]any{
			"id": 1, "created_ts": apiAnyNumber, "actor_id": "owner",
			"tombstoned": false, "field_chars": map[string]any{"sop_md": 2},
		}}))
	})

	t.Run("resetting a built-in keeps the owner's suggested replies for it", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		taskManualSuggestedRepliesPut(t, h, owner, "builtin-role-design", "照手冊")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, shippedReceipt)
		taskManualSuggestedRepliesWantLists(t, h, owner,
			map[string]any{"type_key": "builtin-role-design", "replies": []any{"照手冊"}})
	})

	t.Run("resetting a built-in nobody edited answers the same shipped receipt and retains no version", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		for i := 0; i < 2; i++ {
			status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", owner, "")
			if status != 200 {
				t.Fatalf("reset %d: want 200, got %d (%v)", i+1, status, data)
			}
			apiWantBody(t, data, shippedReceipt)
		}
		apiTestWantRoleDesignManual(t, h, owner, apiTestShippedRoleDesignManual())
		versions := apiTestRoleDesignSopVersions(t, h, owner)
		apiWantValue(t, "versions", any(versions), any([]any{}))
	})

	t.Run("an admin agent may reset a built-in", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		admin := apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-admin")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", admin, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, shippedReceipt)
	})

	t.Run("a manual created on the station answers 409 not applicable and stays as it was", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestCreateTaskManual(t, h, owner, `{"type_key":"tm-quote","display_name":"報價"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/reset", owner, "")
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict", "reset is not applicable to task manual 'tm-quote': "+
			"it was created on this station and has no shipped version — only built-in task manuals can be reset")
		dashboard.wantFrames()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           "",
			"assignee":         map[string]any{},
			"sop_md_chars":     0,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	})

	t.Run("a type key no manual carries answers 404 naming it", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-ghost/reset", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task manual 'tm-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design", owner, `{"purpose":"改過"}`)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/builtin-role-design/reset", agent, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		want := apiTestShippedRoleDesignManual()
		want["purpose"] = "改過"
		want["is_default"] = false
		apiTestWantRoleDesignManual(t, h, owner, want)
	})
}

func TestHandlePatchTaskSopApiTaskManualsTypeKeySopPatchPost(t *testing.T) {
	setup := func(t *testing.T) (*apiServer, http.Handler, string, string) {
		t.Helper()
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestCreateTaskManual(t, h, agent, `{"type_key":"tm-quote","display_name":"報價"}`)
		if status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote", agent,
			`{"sop_md":"# SOP\n步驟一"}`); status != 200 {
			t.Fatalf("seed sop: %d %v", status, data)
		}
		return api, h, owner, agent
	}
	wantSop := func(t *testing.T, h http.Handler, owner, text string, chars int) {
		t.Helper()
		apiTestWantTaskManual(t, h, owner, "tm-quote", map[string]any{
			"type_key":         "tm-quote",
			"display_name":     "報價",
			"purpose":          "",
			"fields":           []any{},
			"sop_md":           text,
			"assignee":         map[string]any{},
			"sop_md_chars":     chars,
			"sop_md_cap_chars": 37500,
			"updated_ts":       apiAnyNumber,
		})
	}

	t.Run("a unique anchor is spliced in place and fans the owner's manual delta", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent,
			`{"edits":[{"old":"步驟一","new":"步驟一\n步驟二"}]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":      "tm-quote",
			"applied_edits": 1,
			"size_chars":    13,
			"cap_chars":     37500,
			"sha256":        "7ef2731f09d79ff3529d190b13e2853e39d01ce10beab4ab44ff4f22856f8172",
		})
		dashboard.wantFrames(apiTestTaskManualFrame(3, "tm-quote", apiTestPlainAgentID))
		asker.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一\n步驟二", 13)
	})

	t.Run("an empty anchor appends to the doc", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent,
			`{"edits":[{"new":"步驟二"}]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":      "tm-quote",
			"applied_edits": 1,
			"size_chars":    13,
			"cap_chars":     37500,
			"sha256":        "7ef2731f09d79ff3529d190b13e2853e39d01ce10beab4ab44ff4f22856f8172",
		})
		dashboard.wantFrames(apiTestTaskManualFrame(3, "tm-quote", apiTestPlainAgentID))
		wantSop(t, h, owner, "# SOP\n步驟一\n步驟二", 13)
	})

	t.Run("an anchor that matches nothing answers 400 and writes nothing", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent,
			`{"edits":[{"old":"步驟九","new":"步驟十"}]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"edits[0]: old not found in the current doc — re-read (get_task_manual) and re-anchor; nothing was written")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("an empty edit list answers 422 and writes nothing", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent, `{"edits":[]}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "edits requires at least one {old, new} entry")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("an edit carrying neither old nor new answers 422 and writes nothing", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent, `{"edits":[{}]}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"edits[0]: neither old nor new was given — an edit needs at least one of them "+
				"(empty old appends new); nothing was written")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("a batch that undoes itself counts its edits but writes nothing and fans nothing", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent,
			`{"edits":[{"old":"步驟一","new":"步驟二"},{"old":"步驟二","new":"步驟一"}]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"type_key":      "tm-quote",
			"applied_edits": 2,
			"size_chars":    9,
			"cap_chars":     37500,
			"sha256":        "4463e39266c9a31c7dea3dc806c1567c97c34ed1d69af09aaedf4a302bc78aad",
		})
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("a patch that would empty the doc answers 400 without allow_shrink", func(t *testing.T) {
		api, h, owner, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", agent,
			`{"edits":[{"old":"# SOP\n步驟一","new":""}]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"patch would empty (or shrink to under a tenth of) the sop_md doc — pass allow_shrink=true "+
				"if this is intended, or use update_task_manual; nothing was written")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("an unknown type key answers 404", func(t *testing.T) {
		api, h, _, agent := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-ghost/sop/patch", agent,
			`{"edits":[{"new":"步驟二"}]}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task manual 'tm-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated machine identity answers 403 because this row requires agent", func(t *testing.T) {
		api, h, owner, _ := setup(t)
		machine := apiTestAgentToken(t, api, ServerSelfHost, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", machine,
			`{"edits":[{"new":"步驟二"}]}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, owner, _ := setup(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/task-manuals/tm-quote/sop/patch", "",
			`{"edits":[{"new":"步驟二"}]}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		wantSop(t, h, owner, "# SOP\n步驟一", 9)
	})
}
