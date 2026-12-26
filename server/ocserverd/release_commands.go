package main

// The release steps run these on the ocserverd they just built, before they
// publish it: the first version that checks signatures is installed by one that
// does not, so a mistake in the check would show only when no station can update.

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"shared"
)

const releaseInstallScript = "install.sh"

// signedMemberPrograms are the programs members.signed names for each platform.
var signedMemberPrograms = append(slices.Clone(memberProgramNames), "officraft")

func cmdCheckRelease(args []string, keys shared.SignatureKeys, bindist fs.FS, out, errOut io.Writer) int {
	if len(args) != 2 {
		fmt.Fprintln(errOut, "usage: ocserverd check-release <version> <folder>")
		return 2
	}
	version, folder := args[0], args[1]
	checked, err := checkReleaseFolder(keys, bindist, version, folder)
	if err != nil {
		fmt.Fprintf(errOut, "[check-release] %s: %v\n", version, err)
		return 1
	}
	fmt.Fprintf(out, "[check-release] %s: signature and %d files ok: %s\n", version, len(checked), strings.Join(checked, " "))
	return 0
}

// checkReleaseFolder checks every file the signed list names, and that the list
// names what a release must have: a tarball for each platform this ocserverd
// carries member programs for, and the install script.
func checkReleaseFolder(keys shared.SignatureKeys, bindist fs.FS, version, folder string) ([]string, error) {
	signed, err := os.ReadFile(filepath.Join(folder, shared.ReleaseSignatureFile))
	if err != nil {
		return nil, err
	}
	files, err := keys.VerifyRelease(signed, version)
	if err != nil {
		return nil, err
	}
	names := []string{releaseInstallScript}
	platforms := bindistPlatforms(bindist)
	if len(platforms) == 0 {
		return nil, errors.New("this ocserverd carries no member programs, so it cannot tell which platforms the release must have")
	}
	for _, platform := range platforms {
		names = append(names, releaseAssetName(version, platform))
	}
	for name := range files {
		names = append(names, name)
	}
	// A tarball the list leaves out would be published and never installed.
	entries, err := os.ReadDir(folder)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".tar.gz") {
			names = append(names, entry.Name())
		}
	}
	slices.Sort(names)
	names = slices.Compact(names)
	for _, name := range names {
		if _, listed := files[name]; !listed {
			return nil, checkReleaseFile(files, name, "")
		}
		data, err := os.ReadFile(filepath.Join(folder, name))
		if err != nil {
			return nil, err
		}
		if err := checkReleaseFile(files, name, shared.SHA256Hex(data)); err != nil {
			return nil, err
		}
	}
	return names, nil
}

func cmdExportMembers(args []string, bindist fs.FS, out, errOut io.Writer) int {
	if len(args) != 1 {
		fmt.Fprintln(errOut, "usage: ocserverd export-members <folder>")
		return 2
	}
	programs, err := exportMembers(bindist, args[0])
	if err != nil {
		fmt.Fprintf(errOut, "[export-members] %v\n", err)
		return 1
	}
	fmt.Fprintf(out, "[export-members] %s and %d programs written: %s\n",
		shared.MembersSignatureFile, len(programs), strings.Join(programs, " "))
	return 0
}

func exportMembers(bindist fs.FS, folder string) ([]string, error) {
	signed, err := fs.ReadFile(bindist, shared.MembersSignatureFile)
	if err != nil {
		return nil, fmt.Errorf("this ocserverd was built without a signed list of its member programs: %w", err)
	}
	platforms := bindistPlatforms(bindist)
	if len(platforms) == 0 {
		return nil, errors.New("this ocserverd carries no member programs")
	}
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(folder, shared.MembersSignatureFile), signed, 0o644); err != nil {
		return nil, err
	}
	var programs []string
	for _, platform := range platforms {
		if err := os.MkdirAll(filepath.Join(folder, platform.dir()), 0o755); err != nil {
			return nil, err
		}
		for _, name := range signedMemberPrograms {
			program := shared.MemberProgram(platform.os, platform.arch, name)
			data, err := fs.ReadFile(bindist, program)
			if err != nil {
				return nil, err
			}
			if err := os.WriteFile(filepath.Join(folder, filepath.FromSlash(program)), data, 0o755); err != nil {
				return nil, err
			}
			programs = append(programs, program)
		}
	}
	return programs, nil
}
