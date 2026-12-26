package shared

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"regexp"
)

// Two signed lists of files come out of a release, both signed with the key that
// also signs the console (frontend/frame/sw.js describes that third one):
//
//   - release.signed, on the release page: the version, and the release's files.
//     The station checks it before it installs a version.
//   - members.signed, inside ocserverd and served at BinariesSignaturePath: the
//     programs a machine runs, by <os>-<arch>/<name>. ocwarden checks it before
//     it replaces itself or ocagent; names it does not know it ignores.
//
// The first line is the base64 signature (ECDSA P-256, SHA-256, r||s) of every
// byte after that line, which is JSON. frontend/scripts/sign-file-list.mjs signs.
//
// 🔴 Installed programs check the lists of every later release, so the format
// cannot change: a station that cannot read one stays on its version for good.
// The names in them are part of it. A machine needs <os>-<arch>/ocwarden and
// <os>-<arch>/ocagent, a station officraft-<version>-<os>-<arch>.tar.gz; after a
// rename or removal none of them updates again.
// 🔴 kind is what keeps one list from passing for another under the same key.
const (
	ReleaseSignatureFile  = "release.signed"
	MembersSignatureFile  = "members.signed"
	BinariesSignaturePath = "/api/binaries/signature"

	releaseListKind = "officraft-release"
	membersListKind = "officraft-members"
)

// SignatureKeys are the public keys a signed list may come from.
type SignatureKeys []*ecdsa.PublicKey

// ReleaseKeys are the keys OffiCraft's releases are signed with: the main one
// and the spare.
var ReleaseKeys = MustSignatureKeys(releaseKeyPoints)

// ErrSignatureMismatch: none of the keys made the signature. Every other error
// of VerifyRelease and VerifyMembers names what a correctly signed list lacks.
var ErrSignatureMismatch = errors.New("no known key made this signature")

type signedFileList struct {
	Kind    string            `json:"kind"`
	Version string            `json:"version,omitempty"`
	Files   map[string]string `json:"files"`
}

var sha256Hex = regexp.MustCompile(`^[0-9a-f]{64}$`)

// VerifyRelease answers the sha256 of each file of that version's release.
func (keys SignatureKeys) VerifyRelease(signed []byte, version string) (map[string]string, error) {
	list, err := keys.verify(signed, releaseListKind)
	if err != nil {
		return nil, err
	}
	if version == "" || list.Version != version {
		return nil, fmt.Errorf("the signed list is for version %q, not %q", list.Version, version)
	}
	return list.Files, nil
}

// VerifyMembers answers the sha256 of each member program, by MemberProgram.
func (keys SignatureKeys) VerifyMembers(signed []byte) (map[string]string, error) {
	list, err := keys.verify(signed, membersListKind)
	if err != nil {
		return nil, err
	}
	return list.Files, nil
}

// MemberProgram is the name a member program has in members.signed.
func MemberProgram(goos, goarch, name string) string { return goos + "-" + goarch + "/" + name }

// SHA256Hex is a file's hash the way the signed lists write it.
func SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (keys SignatureKeys) verify(signed []byte, kind string) (*signedFileList, error) {
	line, body, found := bytes.Cut(signed, []byte("\n"))
	if !found {
		return nil, ErrSignatureMismatch
	}
	signature, err := base64.StdEncoding.Strict().DecodeString(string(line))
	if err != nil || len(signature) != 64 || !keys.made(signature, body) {
		return nil, ErrSignatureMismatch
	}
	var list signedFileList
	dec := json.NewDecoder(bytes.NewReader(body))
	if err := dec.Decode(&list); err != nil {
		return nil, fmt.Errorf("the signed list is not readable: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("the signed list has something after its end")
	}
	if list.Kind != kind {
		return nil, fmt.Errorf("the signed list is of kind %q, not %q", list.Kind, kind)
	}
	if len(list.Files) == 0 {
		return nil, errors.New("the signed list names no file")
	}
	for name, sum := range list.Files {
		if !sha256Hex.MatchString(sum) {
			return nil, fmt.Errorf("the signed list has no sha256 for %q", name)
		}
	}
	return &list, nil
}

func (keys SignatureKeys) made(signature, body []byte) bool {
	digest := sha256.Sum256(body)
	r, s := new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])
	for _, key := range keys {
		if ecdsa.Verify(key, digest[:], r, s) {
			return true
		}
	}
	return false
}

// MustSignatureKeys reads uncompressed points in hex. A bad one stops the program
// at its start, so it cannot get past the first test.
func MustSignatureKeys(points []string) SignatureKeys {
	keys := make(SignatureKeys, 0, len(points))
	for _, point := range points {
		raw, err := hex.DecodeString(point)
		if err != nil {
			panic("shared: a release key is not hex: " + err.Error())
		}
		key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
		if err != nil {
			panic("shared: a release key is not a P-256 point: " + err.Error())
		}
		keys = append(keys, key)
	}
	return keys
}

// Why a machine did not take the station's programs, in self_update.refused of its
// telemetry. The server words its notice by them.
const (
	UpdateRefusedNoSignature  = "no_signature"
	UpdateRefusedBadSignature = "bad_signature"
)
