package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestEveryDSNResolutionIsAnnounced is the call-site guard, and it is the one
// that keeps this change true a year from now. Bundling loadConfig + resolveDSN
// + the announcement into one helper only helps if nobody resolves a DSN any
// other way — a test that only exercises the helper would stay green while a
// new subcommand quietly opened the real database without a word.
//
// So: outside this file's own helper (and outside tests), no non-test file in
// this package may call resolveDSN. AST-walked rather than grepped, so that a
// mention inside a comment or a string does not count and a real call cannot
// hide behind formatting.
func TestEveryDSNResolutionIsAnnounced(t *testing.T) {
	const home = "config_announce_t74.go"
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read package dir: %v", err)
	}
	fset := token.NewFileSet()
	var offenders, muted []string
	scanned, controlHits, writerHits := 0, 0, 0
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() || !strings.HasSuffix(n, ".go") || strings.HasSuffix(n, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(fset, n, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", n, err)
		}
		scanned++
		ast.Inspect(f, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			id, ok := call.Fun.(*ast.Ident)
			if !ok {
				return true
			}
			// SECOND RULE, and it is the one that keeps the announcement
			// AUDIBLE rather than merely present. Seeded and measured: changing
			// cmdServe's writer to io.Discard silences serve — the command the
			// owner named — with one word, and every test in this package stays
			// green, because nothing asserts that a real command prints. The
			// only defence was a comment saying it is a no-op by construction,
			// and a comment is a report, not a guard.
			if id.Name == "announceResolution" {
				if len(call.Args) == 3 {
					if w, ok := call.Args[2].(*ast.Ident); !ok || w.Name != "out" {
						muted = append(muted, n+":"+fset.Position(call.Pos()).String())
					} else {
						writerHits++
					}
				} else {
					muted = append(muted, n+":"+fset.Position(call.Pos()).String()+" (unexpected arity)")
				}
				return true
			}
			if id.Name != "resolveDSN" {
				return true
			}
			if n == home {
				controlHits++
				return true
			}
			offenders = append(offenders, n+":"+fset.Position(call.Pos()).String())
			return true
		})
	}
	// Anti-vacuity, both directions: an empty file list, or a walk that cannot
	// see the one call we KNOW is there, would make this trivially green.
	if scanned < 40 {
		t.Fatalf("only %d non-test .go files scanned — too few to be this package, so a clean result would mean nothing", scanned)
	}
	if controlHits == 0 {
		t.Fatalf("positive control failed: the AST walk found ZERO resolveDSN calls in %s, where announceResolution definitely calls it. The walk is broken, not the package.", home)
	}
	if writerHits < 4 {
		t.Fatalf("only %d call(s) to announceResolution passed the command's own writer — there are four command seats (backup, migrate, openAuthDAL, serve), so anything less means the walk missed some or a seat stopped announcing", writerHits)
	}
	if len(muted) > 0 {
		t.Errorf("announceResolution is called with a writer that is not the command's own `out`: %v\n\nThat silences the announcement while every other test stays green. If a caller genuinely has no writer, it has no business resolving a database either.", muted)
	}
	if len(offenders) > 0 {
		t.Errorf("resolveDSN is called outside %s: %v\n\nEvery command must learn its database THROUGH announceResolution, because that is the only thing that also says so out loud. If you need the DSN somewhere new, call announceResolution — do not resolve it quietly.", home, offenders)
	}
}
