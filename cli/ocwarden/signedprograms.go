package main

import (
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"shared"
	"slices"
)

// signedRelease is set by a release's build (-ldflags "-X main.signedRelease=1")
// and empty in an ocwarden somebody built. A warden that has it installs only
// programs OffiCraft signed.
//
// 🔴 It is about THIS program. Never ask the station whether its programs should
// be signed: a false station would answer no.
//
// 🔴 The value stays the same in every release. One that changes makes every
// release a different ocwarden, which every machine then downloads.
var signedRelease string

func installsOnlySignedPrograms() bool { return signedRelease != "" }

// programsRefused is why programs may not be installed on this machine.
type programsRefused struct {
	reason  string // shared.UpdateRefused…
	program string // "" when the signed list itself is what is wrong
	detail  string
}

func (r *programsRefused) Error() string { return r.detail }

// signedPrograms are the sha256 sums of the programs OffiCraft signed, by
// shared.MemberProgram.
type signedPrograms map[string]string

// fetchSignedList answers nil when the station has no list. Any other status is
// an error, because it does not tell whether the station has one.
func fetchSignedList(get getter) ([]byte, error) {
	status, signed, err := get(shared.BinariesSignaturePath)
	if err != nil {
		return nil, fmt.Errorf("GET %s: %w", shared.BinariesSignaturePath, err)
	}
	switch status {
	case http.StatusOK:
		return signed, nil
	case http.StatusNotFound:
		return nil, nil
	}
	return nil, fmt.Errorf("GET %s: status %d", shared.BinariesSignaturePath, status)
}

func readSignedList(keys shared.SignatureKeys, signed []byte) (signedPrograms, *programsRefused) {
	if signed == nil {
		return nil, &programsRefused{reason: shared.UpdateRefusedNoSignature, detail: "the station provides no signature for its programs"}
	}
	programs, err := keys.VerifyMembers(signed)
	if err != nil {
		return nil, &programsRefused{reason: shared.UpdateRefusedBadSignature, detail: err.Error()}
	}
	return programs, nil
}

// signs is false for a program the list does not name.
func (s signedPrograms) signs(member string, program []byte) bool {
	sum, listed := s[member]
	return listed && sum == shared.SHA256Hex(program)
}

func (s signedPrograms) requireListed(name string) *programsRefused {
	member := ownPlatformProgram(name)
	if _, listed := s[member]; listed {
		return nil
	}
	return &programsRefused{reason: shared.UpdateRefusedBadSignature, program: name,
		detail: fmt.Sprintf("the signed list does not name %s", member)}
}

func (s signedPrograms) requireSigned(name string, program []byte) *programsRefused {
	if refused := s.requireListed(name); refused != nil {
		return refused
	}
	if s.signs(ownPlatformProgram(name), program) {
		return nil
	}
	return &programsRefused{reason: shared.UpdateRefusedBadSignature, program: name,
		detail: fmt.Sprintf("the %s the station serves is not the one in the signed list", name)}
}

func ownPlatformProgram(name string) string {
	return shared.MemberProgram(runtime.GOOS, runtime.GOARCH, name)
}

// checkMembersCmd is how a release checks its own programs before it is
// uploaded, with the code that will check them on every machine.
func checkMembersCmd(args []string, keys shared.SignatureKeys, out, errOut io.Writer) int {
	if len(args) != 1 {
		fmt.Fprintln(errOut, "usage: ocwarden check-members <folder>")
		return 2
	}
	count, err := checkMembers(args[0], keys)
	if err != nil {
		fmt.Fprintf(errOut, "[ocwarden check-members] FATAL: %v\n", err)
		return 1
	}
	fmt.Fprintf(out, "[ocwarden check-members] %s is signed and matches all %d programs\n", shared.MembersSignatureFile, count)
	return 0
}

func checkMembers(folder string, keys shared.SignatureKeys) (int, error) {
	signed, err := os.ReadFile(filepath.Join(folder, shared.MembersSignatureFile))
	if err != nil {
		return 0, err
	}
	programs, refused := readSignedList(keys, signed)
	if refused != nil {
		return 0, fmt.Errorf("%s: %w", shared.MembersSignatureFile, refused)
	}
	var problems []error
	for _, member := range slices.Sorted(maps.Keys(programs)) {
		data, err := os.ReadFile(filepath.Join(folder, filepath.FromSlash(member)))
		if err != nil {
			problems = append(problems, err)
		} else if !programs.signs(member, data) {
			problems = append(problems, fmt.Errorf("%s is not the one in the signed list", member))
		}
	}
	return len(programs), errors.Join(problems...)
}
