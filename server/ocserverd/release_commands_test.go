package main

import (
	"bytes"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"shared"
	"shared/signedfilestest"
)

// releaseTestPlatforms is what an ocserverd built for a release carries.
var releaseTestPlatforms = fstest.MapFS{
	"mcp-catalog.json":      {Data: []byte("{}")},
	"darwin-arm64/ocwarden": {Data: []byte("mac warden")}, "darwin-arm64/ocagent": {Data: []byte("mac agent")}, "darwin-arm64/officraft": {Data: []byte("mac anchor")},
	"linux-amd64/ocwarden": {Data: []byte("amd warden")}, "linux-amd64/ocagent": {Data: []byte("amd agent")}, "linux-amd64/officraft": {Data: []byte("amd anchor")},
	"linux-arm64/ocwarden": {Data: []byte("arm warden")}, "linux-arm64/ocagent": {Data: []byte("arm agent")},
	"linux-arm64/officraft": {Data: []byte("arm anchor")},
}

func releaseTestWrite(t *testing.T, folder string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(folder, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCmdCheckRelease(t *testing.T) {
	ours, spare := signedfilestest.NewSigner(t), signedfilestest.NewSigner(t)
	keys := signedfilestest.Keys(ours, spare)
	const (
		mac = "officraft-v1.2.3-darwin-arm64.tar.gz"
		amd = "officraft-v1.2.3-linux-amd64.tar.gz"
		arm = "officraft-v1.2.3-linux-arm64.tar.gz"
	)
	built := map[string]string{mac: "mac", amd: "amd", arm: "arm", "install.sh": "script"}
	hashes := func(files map[string]string) map[string]string {
		out := map[string]string{}
		for name, body := range files {
			out[name] = shared.SHA256Hex([]byte(body))
		}
		return out
	}
	without := func(name string) map[string]string {
		out := maps.Clone(built)
		delete(out, name)
		return out
	}
	const okLine = "[check-release] v1.2.3: signature and 4 files ok: install.sh " + mac + " " + amd + " " + arm + "\n"

	for _, tc := range []struct {
		name    string
		files   map[string]string
		signed  []byte
		bindist fs.FS
		code    int
		out     string
		err     string
	}{
		{name: "a complete release passes", files: built, signed: ours.Release(t, "v1.2.3", hashes(built)), out: okLine},
		{name: "one signed with the spare key passes", files: built, signed: spare.Release(t, "v1.2.3", hashes(built)), out: okLine},
		{name: "other files beside it do not matter", files: map[string]string{mac: "mac", amd: "amd", arm: "arm", "install.sh": "script", "checksums.txt": "x"},
			signed: ours.Release(t, "v1.2.3", hashes(built)), out: okLine},
		{name: "another key is refused", files: built, signed: signedfilestest.NewSigner(t).Release(t, "v1.2.3", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: no known key made this signature\n"},
		{name: "another version is refused", files: built, signed: ours.Release(t, "v1.2.2", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: the signed list is for version \"v1.2.2\", not \"v1.2.3\"\n"},
		{name: "a member list is refused", files: built, signed: ours.Members(t, hashes(built)), code: 1,
			err: "[check-release] v1.2.3: the signed list is of kind \"officraft-members\", not \"officraft-release\"\n"},
		{name: "no signed list is refused", files: built, code: 1,
			err: "[check-release] v1.2.3: open {folder}/release.signed: no such file or directory\n"},
		{name: "a changed tarball of any platform is refused", files: map[string]string{mac: "mac", amd: "amd", arm: "arM", "install.sh": "script"},
			signed: ours.Release(t, "v1.2.3", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: " + arm + " has sha256 " + shared.SHA256Hex([]byte("arM")) + ", the signed list says " + shared.SHA256Hex([]byte("arm")) + "\n"},
		{name: "a changed install.sh is refused", files: map[string]string{mac: "mac", amd: "amd", arm: "arm", "install.sh": "scripT"},
			signed: ours.Release(t, "v1.2.3", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: install.sh has sha256 " + shared.SHA256Hex([]byte("scripT")) + ", the signed list says " + shared.SHA256Hex([]byte("script")) + "\n"},
		{name: "a listed file that is not there is refused", files: without(amd), signed: ours.Release(t, "v1.2.3", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: open {folder}/" + amd + ": no such file or directory\n"},
		{name: "a list without one of the platforms is refused", files: without(amd), signed: ours.Release(t, "v1.2.3", hashes(without(amd))), code: 1,
			err: "[check-release] v1.2.3: the signed list does not name " + amd + "\n"},
		{name: "a list without install.sh is refused", files: built, signed: ours.Release(t, "v1.2.3", hashes(without("install.sh"))), code: 1,
			err: "[check-release] v1.2.3: the signed list does not name install.sh\n"},
		{name: "a tarball the list leaves out is refused", files: map[string]string{mac: "mac", amd: "amd", arm: "arm", "install.sh": "script", "officraft-v1.2.3-linux-riscv64.tar.gz": "x"},
			signed: ours.Release(t, "v1.2.3", hashes(built)), code: 1,
			err: "[check-release] v1.2.3: the signed list does not name officraft-v1.2.3-linux-riscv64.tar.gz\n"},
		{name: "an ocserverd without member programs cannot tell and refuses", files: built, signed: ours.Release(t, "v1.2.3", hashes(built)),
			bindist: fstest.MapFS{}, code: 1,
			err: "[check-release] v1.2.3: this ocserverd carries no member programs, so it cannot tell which platforms the release must have\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			folder := t.TempDir()
			releaseTestWrite(t, folder, tc.files)
			if tc.signed != nil {
				releaseTestWrite(t, folder, map[string]string{"release.signed": string(tc.signed)})
			}
			var bindist fs.FS = releaseTestPlatforms
			if tc.bindist != nil {
				bindist = tc.bindist
			}
			var out, errOut bytes.Buffer
			code := cmdCheckRelease([]string{"v1.2.3", folder}, keys, bindist, &out, &errOut)
			wantErr := strings.ReplaceAll(tc.err, "{folder}", folder)
			if code != tc.code || out.String() != tc.out || errOut.String() != wantErr {
				t.Errorf("rc %d\nout %q\nerr %q\nwant rc %d\nout %q\nerr %q", code, out.String(), errOut.String(), tc.code, tc.out, wantErr)
			}
		})
	}
}

func TestCmdExportMembers(t *testing.T) {
	signed := maps.Clone(releaseTestPlatforms)
	signed["members.signed"] = &fstest.MapFile{Data: []byte("the signed list")}

	t.Run("writes the list and every program of every platform, executable", func(t *testing.T) {
		folder := filepath.Join(t.TempDir(), "members")
		var out, errOut bytes.Buffer
		code := cmdExportMembers([]string{folder}, signed, &out, &errOut)
		if code != 0 || errOut.String() != "" ||
			out.String() != "[export-members] members.signed and 9 programs written: darwin-arm64/ocwarden darwin-arm64/ocagent darwin-arm64/officraft "+
				"linux-amd64/ocwarden linux-amd64/ocagent linux-amd64/officraft linux-arm64/ocwarden linux-arm64/ocagent linux-arm64/officraft\n" {
			t.Fatalf("rc %d out %q err %q", code, out.String(), errOut.String())
		}
		got := map[string]string{}
		if err := filepath.WalkDir(folder, func(path string, e fs.DirEntry, err error) error {
			if err != nil || e.IsDir() {
				return err
			}
			rel, _ := filepath.Rel(folder, path)
			data, err := os.ReadFile(path)
			got[rel] = string(data)
			if info, _ := e.Info(); rel != "members.signed" && info.Mode().Perm()&0o100 == 0 {
				t.Errorf("%s is not executable", rel)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		want := map[string]string{"members.signed": "the signed list",
			"darwin-arm64/ocwarden": "mac warden", "darwin-arm64/ocagent": "mac agent", "darwin-arm64/officraft": "mac anchor",
			"linux-amd64/ocwarden": "amd warden", "linux-amd64/ocagent": "amd agent", "linux-amd64/officraft": "amd anchor",
			"linux-arm64/ocwarden": "arm warden", "linux-arm64/ocagent": "arm agent", "linux-arm64/officraft": "arm anchor"}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("wrote %v, want %v", got, want)
		}
	})

	halfBuilt := maps.Clone(signed)
	delete(halfBuilt, "linux-amd64/ocagent")
	for _, tc := range []struct {
		name    string
		bindist fs.FS
		err     string
	}{
		{"a build without a signed list fails", releaseTestPlatforms,
			"[export-members] this ocserverd was built without a signed list of its member programs: open members.signed: file does not exist\n"},
		{"a build without programs fails", fstest.MapFS{"members.signed": {Data: []byte("x")}}, "[export-members] this ocserverd carries no member programs\n"},
		{"a platform without one of the programs fails", halfBuilt, "[export-members] open linux-amd64/ocagent: file does not exist\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out, errOut bytes.Buffer
			if code := cmdExportMembers([]string{t.TempDir()}, tc.bindist, &out, &errOut); code != 1 || out.String() != "" || errOut.String() != tc.err {
				t.Errorf("rc %d out %q err %q, want rc 1 err %q", code, out.String(), errOut.String(), tc.err)
			}
		})
	}
}

// The release steps run these where there is no station: the program must not
// ask for its configuration, and says why it refused on stderr.
func TestReleaseCommandsNeedNoStation(t *testing.T) {
	folder := t.TempDir()
	signer := signedfilestest.NewSigner(t)
	releaseTestWrite(t, folder, map[string]string{"release.signed": string(signer.Release(t, "v1.2.3", map[string]string{"install.sh": strings.Repeat("0", 64)}))})
	noEnv := func(key string) string {
		t.Errorf("asked for $%s", key)
		return ""
	}
	for _, tc := range []struct {
		argv []string
		code int
		err  string
	}{
		{[]string{"check-release", "v1.2.3", folder}, 1, "[check-release] v1.2.3: no known key made this signature\n"},
		{[]string{"check-release", "v1.2.3"}, 2, "usage: ocserverd check-release <version> <folder>\n"},
		{[]string{"export-members"}, 2, "usage: ocserverd export-members <folder>\n"},
	} {
		var out bytes.Buffer
		var code int
		stderr := releaseTestStderr(t, func() { code = realMain(tc.argv, noEnv, &out) })
		if code != tc.code || out.String() != "" || stderr != tc.err {
			t.Errorf("%q: rc %d out %q err %q, want rc %d err %q", tc.argv, code, out.String(), stderr, tc.code, tc.err)
		}
	}
}

func releaseTestStderr(t *testing.T, run func()) string {
	t.Helper()
	f, err := os.CreateTemp(t.TempDir(), "stderr")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	shipped := os.Stderr
	os.Stderr = f
	defer func() { os.Stderr = shipped }()
	run()
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
