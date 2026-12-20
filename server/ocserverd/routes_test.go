// Skeleton generated from server/ocserverd/routes.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"testing"
)

func TestVerifyDiffShareSig(t *testing.T) {
	key := []byte("active")
	keys := newKeyring([]signingKey{{ID: "k-active", Key: key}}, "k-active")
	before := " padded-before "
	after := "doc:global_context/global/current/text"
	labelBefore := "初始欄"
	labelAfter := "目前欄"
	sig := diffSigFor(key, before, after, labelBefore, labelAfter)

	request := func(b, a, lb, la string) *http.Request {
		q := url.Values{
			diffParamBefore:     {b},
			diffParamAfter:      {a},
			diffParamLabelBefor: {lb},
			diffParamLabelAfter: {la},
		}
		return httptest.NewRequest(http.MethodGet, "/api/diff?"+q.Encode(), nil)
	}

	if !verifyDiffShareSig(keys, request(before, after, labelBefore, labelAfter), sig) {
		t.Fatal("a signature for all four raw comparison fields was refused")
	}

	for _, tc := range []struct {
		name        string
		before      string
		after       string
		labelBefore string
		labelAfter  string
	}{
		{name: "changed before address", before: "padded-before", after: after, labelBefore: labelBefore, labelAfter: labelAfter},
		{name: "changed after address", before: before, after: "doc:other", labelBefore: labelBefore, labelAfter: labelAfter},
		{name: "changed before label", before: before, after: after, labelBefore: "初始", labelAfter: labelAfter},
		{name: "changed after label", before: before, after: after, labelBefore: labelBefore, labelAfter: "現在欄"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if verifyDiffShareSig(keys, request(tc.before, tc.after, tc.labelBefore, tc.labelAfter), sig) {
				t.Fatalf("changed comparison field was accepted: %#v", tc)
			}
		})
	}
}

func TestRouteTableCoversSpecSurface(t *testing.T) {
	raw, err := os.ReadFile("../../spec/openapi.json")
	if err != nil {
		t.Fatalf("read spec/openapi.json: %v", err)
	}
	var doc struct {
		Paths map[string]map[string]json.RawMessage `json:"paths"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse spec/openapi.json: %v", err)
	}
	type mcpFacet struct {
		Include *bool  `json:"include"`
		Name    string `json:"name"`
	}
	specOps := map[string]mcpFacet{}
	for path, item := range doc.Paths {
		for method, rawOp := range item {
			switch method {
			case "get", "post", "put", "patch", "delete", "head", "options", "trace":
			default:
				continue
			}
			var op struct {
				XMCP *mcpFacet `json:"x-mcp"`
			}
			if err := json.Unmarshal(rawOp, &op); err != nil {
				t.Fatalf("parse %s %s: %v", method, path, err)
			}
			key := strings.ToUpper(method) + " " + path
			if op.XMCP == nil || op.XMCP.Include == nil {
				t.Fatalf("spec operation %s has no x-mcp.include", key)
			}
			specOps[key] = *op.XMCP
		}
	}

	api, _, _, _ := newAPITestServer(t)
	specs := routeSpecs(&ServerInterfaceWrapper{Handler: api})
	tableOps := map[string]bool{}
	for _, spec := range specs {
		key := spec.Method + " " + spec.Path
		tableOps[key] = true
		facet, ok := specOps[key]
		if !ok {
			t.Errorf("route table has %s, spec/openapi.json does not", key)
			continue
		}
		if *facet.Include == spec.MCPExclude {
			t.Errorf("%s: x-mcp.include = %v, route table MCPExclude = %v", key, *facet.Include, spec.MCPExclude)
			continue
		}
		if spec.MCPExclude {
			continue
		}
		if facet.Name != spec.toolName() {
			t.Errorf("%s: x-mcp.name = %q, route table tool name = %q", key, facet.Name, spec.toolName())
		}
	}
	var missing []string
	for key := range specOps {
		if !tableOps[key] {
			missing = append(missing, key)
		}
	}
	sort.Strings(missing)
	for _, key := range missing {
		t.Errorf("spec/openapi.json has %s, route table does not", key)
	}
}

func TestRouteSpecs(t *testing.T) {
	api, _, _, _ := newAPITestServer(t)
	specs := routeSpecs(&ServerInterfaceWrapper{Handler: api})

	seen := make(map[string]bool, len(specs))
	for _, spec := range specs {
		key := spec.Method + " " + spec.Path
		if seen[key] {
			t.Fatalf("route table contains duplicate row %q", key)
		}
		seen[key] = true
		if spec.Handler == nil {
			t.Fatalf("route %q has no generated wrapper handler", key)
		}
		switch spec.Auth {
		case authPublic:
			if spec.Requires != requiresPublic {
				t.Fatalf("public route %q requires %s, want public", key, spec.Requires)
			}
		case authGated:
			if _, ok := principalRank[spec.Requires]; !ok {
				t.Fatalf("gated route %q has unknown principal floor %s", key, spec.Requires)
			}
		default:
			t.Fatalf("route %q has unknown auth class %q", key, spec.Auth)
		}
	}

	for _, key := range []string{
		http.MethodGet + " /api/outsource-workers",
		http.MethodGet + " /api/outsource-workers/{id}",
	} {
		if seen[key] {
			t.Fatalf("retired route %q remains callable", key)
		}
	}
	if !seen[http.MethodGet+" /api/outsource-workers/{id}/boot-context"] {
		t.Fatal("worker-specific boot-context route is missing")
	}

	for _, tc := range []struct {
		method   string
		path     string
		auth     string
		requires principalClass
		exclude  bool
		mcpTool  string
	}{
		{method: http.MethodGet, path: "/api/version", auth: authPublic, requires: requiresPublic},
		{method: http.MethodPost, path: "/api/mcp", auth: authGated, requires: principalMachine, exclude: true},
		{method: http.MethodGet, path: "/api/release/check", auth: authGated, requires: principalAdminAgent, mcpTool: "check_release"},
		{method: http.MethodPost, path: "/api/tasks/{task_id}/mark-done", auth: authGated, requires: principalAgent, mcpTool: "mark_task_done"},
		{method: http.MethodPost, path: "/api/tasks/{task_id}/mark-terminated", auth: authGated, requires: principalAgent, mcpTool: "mark_task_terminated"},
		{method: http.MethodPost, path: "/api/tasks/{task_id}/mark-duplicated", auth: authGated, requires: principalAgent, mcpTool: "mark_task_duplicated"},
		{method: http.MethodPost, path: "/api/tasks/{task_id}/force-done", auth: authGated, requires: principalAdminAgent, mcpTool: "force_task_done"},
		{method: http.MethodGet, path: "/api/secrets", auth: authGated, requires: principalOwner, exclude: true},
		{method: http.MethodPost, path: "/api/secrets", auth: authGated, requires: principalOwner, exclude: true},
		{method: http.MethodPatch, path: "/api/secrets/{secret_id}", auth: authGated, requires: principalOwner, exclude: true},
		{method: http.MethodDelete, path: "/api/secrets/{secret_id}", auth: authGated, requires: principalOwner, exclude: true},
		{method: http.MethodGet, path: "/api/self/secrets", auth: authGated, requires: principalAgent, exclude: true},
		{method: http.MethodPost, path: "/api/self/secrets/reveal", auth: authGated, requires: principalAgent, exclude: true},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			var got *RouteSpec
			for i := range specs {
				if specs[i].Method == tc.method && specs[i].Path == tc.path {
					got = &specs[i]
					break
				}
			}
			if got == nil {
				t.Fatalf("route %s %s is missing", tc.method, tc.path)
			}
			if got.Auth != tc.auth || got.Requires != tc.requires || got.MCPExclude != tc.exclude || got.MCPTool != tc.mcpTool {
				t.Fatalf("route row = %#v, want auth=%q requires=%s exclude=%v mcp_tool=%q", got, tc.auth, tc.requires, tc.exclude, tc.mcpTool)
			}
		})
	}

	t.Run("the two tool names T-182 replaced are gone from the callable surface", func(t *testing.T) {
		// MCPTool IS the live tool name (RouteSpec.toolName), so a row that
		// kept its old name is a renamed tool that never renamed. Nothing else
		// in this package reads these strings, which is why they are pinned
		// here rather than left to the committed catalog.
		for _, spec := range specs {
			switch spec.toolName() {
			case "terminate_task", "mark_duplicate":
				t.Fatalf("route %s %s still answers to %q — it was replaced by "+
					"mark_task_terminated / mark_task_duplicated",
					spec.Method, spec.Path, spec.toolName())
			}
		}
	})
}
