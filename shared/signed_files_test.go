package shared_test

import (
	"encoding/base64"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"

	"shared"
	"shared/signedfilestest"
)

const programSHA = "1310ca2c8932dbd118668bd97442558a3e1f546b5e15c69699dfbd6024f548d8"

// testdata was signed by frontend/scripts/sign-file-list.mjs, with a key that
// was thrown away afterwards.
var signerScriptKeys = shared.MustSignatureKeys([]string{"0494e6110558d8f767d6223b42cdb679f020e7cbc5e1932147b59a2302142d79270a182fe6b25fa71bec57ced196f2db68007dfb635dad9bc53bb30ba441b8f3bc"})

func signedByScript(t *testing.T, name string) []byte {
	t.Helper()
	signed, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return signed
}

func TestVerifyRelease(t *testing.T) {
	ours, spare, stranger := signedfilestest.NewSigner(t), signedfilestest.NewSigner(t), signedfilestest.NewSigner(t)
	keys := signedfilestest.Keys(ours, spare)
	files := map[string]string{"install.sh": programSHA}

	t.Run("answers the files of a list the release script signed", func(t *testing.T) {
		got, err := signerScriptKeys.VerifyRelease(signedByScript(t, "release.signed"), "v1.2.3")
		want := map[string]string{"officraft-v1.2.3-linux-arm64.tar.gz": programSHA}
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v, %v; want %v", got, err, want)
		}
	})
	t.Run("accepts either key", func(t *testing.T) {
		for _, signer := range []signedfilestest.Signer{ours, spare} {
			if got, err := keys.VerifyRelease(signer.Release(t, "v1.2.3", files), "v1.2.3"); err != nil || !reflect.DeepEqual(got, files) {
				t.Fatalf("got %v, %v; want %v", got, err, files)
			}
		}
	})

	signed := ours.Release(t, "v1.2.3", files)
	line, body, _ := strings.Cut(string(signed), "\n")
	for name, bad := range map[string][]byte{
		"another key":                    stranger.Release(t, "v1.2.3", files),
		"a changed hash":                 []byte(strings.Replace(string(signed), "1310ca", "1310cb", 1)),
		"a changed version":              []byte(strings.Replace(string(signed), "v1.2.3", "v1.2.4", 1)),
		"another list's signature":       []byte(strings.SplitN(string(ours.Release(t, "v9.9.9", files)), "\n", 2)[0] + "\n" + body),
		"no signature line":              []byte(body),
		"a signature cut short":          []byte(line[:40] + "\n" + body),
		"an all-zero signature":          []byte(base64.StdEncoding.EncodeToString(make([]byte, 64)) + "\n" + body),
		"an empty file":                  {},
		"a key this build does not know": signedByScript(t, "release.signed"),
	} {
		t.Run("refuses "+name, func(t *testing.T) {
			if got, err := keys.VerifyRelease(bad, "v1.2.3"); got != nil || !errors.Is(err, shared.ErrSignatureMismatch) {
				t.Fatalf("got %v, %v; want ErrSignatureMismatch", got, err)
			}
		})
	}

	for name, tc := range map[string]struct {
		signed []byte
		want   string
	}{
		"a list of another version": {ours.Release(t, "v1.2.2", files), `the signed list is for version "v1.2.2", not "v1.2.3"`},
		"a members list":            {ours.Members(t, files), `the signed list is of kind "officraft-members", not "officraft-release"`},
		"a console's list": {ours.Sign(t, map[string]any{"format": 1, "sequence": 1, "worker": "/sw.js", "start": []string{}, "files": files}),
			`the signed list is of kind "", not "officraft-release"`},
		"a list of no files":  {ours.Release(t, "v1.2.3", map[string]string{}), "the signed list names no file"},
		"a hash that is none": {ours.Release(t, "v1.2.3", map[string]string{"install.sh": "abc"}), `the signed list has no sha256 for "install.sh"`},
	} {
		t.Run("refuses "+name+" although the signature is right", func(t *testing.T) {
			got, err := keys.VerifyRelease(tc.signed, "v1.2.3")
			if got != nil || err == nil || err.Error() != tc.want {
				t.Fatalf("got %v, %v; want %q", got, err, tc.want)
			}
		})
	}
	t.Run("refuses a list without a version when none was asked for", func(t *testing.T) {
		got, err := keys.VerifyRelease(ours.Release(t, "", files), "")
		if want := `the signed list is for version "", not ""`; got != nil || err == nil || err.Error() != want {
			t.Fatalf("got %v, %v; want %q", got, err, want)
		}
	})
}

func TestVerifyMembers(t *testing.T) {
	ours := signedfilestest.NewSigner(t)
	files := map[string]string{shared.MemberProgram("linux", "arm64", "ocwarden"): programSHA}

	t.Run("answers the programs of a list the release script signed", func(t *testing.T) {
		got, err := signerScriptKeys.VerifyMembers(signedByScript(t, "members.signed"))
		if want := map[string]string{"linux-arm64/ocwarden": programSHA}; err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v, %v; want %v", got, err, want)
		}
	})
	t.Run("refuses another key", func(t *testing.T) {
		if got, err := signedfilestest.Keys(signedfilestest.NewSigner(t)).VerifyMembers(ours.Members(t, files)); got != nil || !errors.Is(err, shared.ErrSignatureMismatch) {
			t.Fatalf("got %v, %v; want ErrSignatureMismatch", got, err)
		}
	})
	t.Run("refuses a release list although the signature is right", func(t *testing.T) {
		got, err := signedfilestest.Keys(ours).VerifyMembers(ours.Release(t, "v1.2.3", files))
		if want := `the signed list is of kind "officraft-release", not "officraft-members"`; got != nil || err == nil || err.Error() != want {
			t.Fatalf("got %v, %v; want %q", got, err, want)
		}
	})
}

func TestReleaseKeys(t *testing.T) {
	if len(shared.ReleaseKeys) != 2 {
		t.Fatalf("this build trusts %d keys, want the main one and the spare", len(shared.ReleaseKeys))
	}
}

func TestSHA256Hex(t *testing.T) {
	if got := shared.SHA256Hex([]byte("program")); got != programSHA {
		t.Fatalf("got %s, want %s", got, programSHA)
	}
}
