// Skeleton generated from server/ocserverd/avatar_bundle.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"bytes"
	"encoding/base64"
	"reflect"
	"strings"
	"testing"
)

func TestValidImageValue(t *testing.T) {
	valid := []struct {
		name string
		mime string
		raw  []byte
	}{
		{name: "png", mime: "image/png", raw: []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}},
		{name: "jpeg", mime: "image/jpeg", raw: []byte{0xff, 0xd8, 0xff}},
		{name: "webp", mime: "image/webp", raw: []byte{'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P'}},
		{name: "gif89a", mime: "image/gif", raw: []byte("GIF89a")},
		{name: "gif87a", mime: "image/gif", raw: []byte("GIF87a")},
	}
	for _, tt := range valid {
		t.Run(tt.name, func(t *testing.T) {
			if err := validImageValue(imageDataURI(tt.mime, tt.raw), avatarMimes, len(tt.raw), maxAvatarValueLen); err != nil {
				t.Fatalf("validImageValue: %v", err)
			}
		})
	}

	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	tests := []struct {
		name  string
		value string
		max   int
		want  string
	}{
		{name: "empty", value: "", max: maxAvatarBytes, want: "must not be empty"},
		{name: "not a data URI", value: "https://example.test/image.png", max: maxAvatarBytes, want: "base64 data"},
		{name: "missing payload separator", value: "data:image/png;base64", max: maxAvatarBytes, want: "base64 data"},
		{name: "missing base64 marker", value: "data:image/png," + base64.StdEncoding.EncodeToString(png), max: maxAvatarBytes, want: "base64-encoded"},
		{name: "svg is not an allowed mime", value: imageDataURI("image/svg+xml", png), max: maxAvatarBytes, want: "not an allowed image type"},
		{name: "a gif signature off by one byte fails the magic check", value: imageDataURI("image/gif", []byte("GIF88a")), max: maxAvatarBytes, want: "magic-byte check failed"},
		{name: "invalid base64 alphabet", value: "data:image/png;base64,!!!!", max: maxAvatarBytes, want: "invalid base64"},
		{name: "invalid base64 length", value: "data:image/png;base64," + base64.StdEncoding.EncodeToString(png) + "A", max: maxAvatarBytes, want: "invalid base64"},
		{name: "empty decoded payload", value: "data:image/png;base64,====", max: maxAvatarBytes, want: "invalid base64"},
		{name: "declared mime does not match magic", value: imageDataURI("image/jpeg", png), max: maxAvatarBytes, want: "magic-byte check failed"},
		{name: "raw value cap", value: strings.Repeat("x", maxAvatarValueLen+1), max: maxAvatarBytes, want: "data URI is too long"},
		{name: "decoded byte cap", value: imageDataURI("image/png", append(append([]byte{}, png...), bytes.Repeat([]byte{'x'}, maxAvatarBytes-len(png)+1)...)), max: maxAvatarBytes, want: "decoded image is too large"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := validImageValue(tt.value, avatarMimes, tt.max, maxAvatarValueLen)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validImageValue() error = %v, want substring %q", err, tt.want)
			}
		})
	}
}

func TestValidateAvatars(t *testing.T) {
	valid := imageDataURI("image/png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a})
	if err := validateAvatars(nil, "theme[0]"); err != nil {
		t.Fatalf("validateAvatars(nil): %v", err)
	}
	gif := imageDataURI("image/gif", []byte("GIF89a"))
	values := map[string]string{"staff": valid, "outsource": gif, "owner": valid, "assistant": valid}
	if err := validateAvatars(&values, "theme[0]"); err != nil {
		t.Fatalf("validateAvatars(valid): %v", err)
	}
	pngOfSize := func(n int) string {
		return imageDataURI("image/png", append([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}, make([]byte, n-8)...))
	}
	t.Run("an image of exactly 256 KiB is accepted", func(t *testing.T) {
		atCap := map[string]string{"staff": pngOfSize(262144)}
		if err := validateAvatars(&atCap, "theme[0]"); err != nil {
			t.Fatalf("validateAvatars(262144 bytes): %v", err)
		}
	})
	t.Run("an image one byte past 256 KiB is refused", func(t *testing.T) {
		pastCap := map[string]string{"staff": pngOfSize(262145)}
		err := validateAvatars(&pastCap, "theme[0]")
		const want = "theme[0]: avatars[staff] decoded image is too large (max 262144 bytes)"
		if err == nil || err.Error() != want {
			t.Fatalf("validateAvatars(262145 bytes) error = %v, want %q", err, want)
		}
	})
	for _, tt := range []struct {
		name string
		data map[string]string
		want string
	}{
		{name: "unknown kind", data: map[string]string{"robot": valid}, want: "not allowed"},
		{name: "invalid image", data: map[string]string{"staff": "not-an-image"}, want: "avatars[staff]"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateAvatars(&tt.data, "theme[0]"); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validateAvatars() error = %v, want substring %q", err, tt.want)
			}
		})
	}
}

func TestValidateAvatarStates(t *testing.T) {
	png := imageDataURI("image/png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a})
	gif := imageDataURI("image/gif", []byte("GIF89a"))
	str := func(v string) *string { return &v }
	t.Run("an absent overlay is admissible", func(t *testing.T) {
		if err := validateAvatarStates(nil, "theme[0]"); err != nil {
			t.Fatalf("validateAvatarStates(nil): %v", err)
		}
	})
	t.Run("every member role with any of the three states is admissible", func(t *testing.T) {
		states := map[string]ThemeAvatarStateImagesDTO{
			"staff":     {Idle: str(png), Waiting: str(gif), Busy: str(png)},
			"outsource": {Busy: str(gif)},
			"assistant": {Waiting: str(png)},
		}
		if err := validateAvatarStates(&states, "theme[0]"); err != nil {
			t.Fatalf("validateAvatarStates(valid): %v", err)
		}
	})
	for _, tt := range []struct {
		name   string
		states map[string]ThemeAvatarStateImagesDTO
		want   string
	}{
		{
			name:   "the owner key is refused",
			states: map[string]ThemeAvatarStateImagesDTO{"owner": {Idle: str(png)}},
			want:   `theme[0]: avatarStates kind "owner" is not allowed (only assistant, outsource, staff)`,
		},
		{
			name:   "an unknown role is refused",
			states: map[string]ThemeAvatarStateImagesDTO{"robot": {Idle: str(png)}},
			want:   `theme[0]: avatarStates kind "robot" is not allowed (only assistant, outsource, staff)`,
		},
		{
			name:   "an svg state image is refused",
			states: map[string]ThemeAvatarStateImagesDTO{"staff": {Busy: str(imageDataURI("image/svg+xml", []byte("<svg/>")))}},
			want:   `theme[0]: avatarStates[staff][busy] mime "image/svg+xml" is not an allowed image type (only image/png, image/jpeg, image/webp, image/gif)`,
		},
		{
			name: "a state image one byte past 256 KiB is refused",
			states: map[string]ThemeAvatarStateImagesDTO{"assistant": {Idle: str(imageDataURI("image/png",
				append([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}, make([]byte, 262145-8)...)))}},
			want: "theme[0]: avatarStates[assistant][idle] decoded image is too large (max 262144 bytes)",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := validateAvatarStates(&tt.states, "theme[0]")
			if err == nil || err.Error() != tt.want {
				t.Fatalf("validateAvatarStates() error = %v, want %q", err, tt.want)
			}
		})
	}
}

func TestValidateBackgrounds(t *testing.T) {
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	large := append(append([]byte{}, png...), bytes.Repeat([]byte{'x'}, maxAvatarBytes-len(png)+1)...)
	valid := imageDataURI("image/png", large)
	if err := validateBackgrounds(nil, "theme[0]"); err != nil {
		t.Fatalf("validateBackgrounds(nil): %v", err)
	}
	backgrounds := map[string]string{"canvas": valid}
	if err := validateBackgrounds(&backgrounds, "theme[0]"); err != nil {
		t.Fatalf("validateBackgrounds(valid large image): %v", err)
	}
	const backgroundCap = 1024 * 1024
	pngOfSize := func(n int) string {
		return imageDataURI("image/png", append(append([]byte{}, png...), make([]byte, n-len(png))...))
	}
	t.Run("an image exactly at the background cap is accepted", func(t *testing.T) {
		atCap := map[string]string{"canvas": pngOfSize(backgroundCap)}
		if err := validateBackgrounds(&atCap, "theme[0]"); err != nil {
			t.Fatalf("validateBackgrounds(%d bytes): %v", backgroundCap, err)
		}
	})
	t.Run("an image one byte past the background cap is refused", func(t *testing.T) {
		pastCap := map[string]string{"canvas": pngOfSize(backgroundCap + 1)}
		err := validateBackgrounds(&pastCap, "theme[0]")
		const want = "theme[0]: backgrounds[canvas] decoded image is too large (max 1048576 bytes)"
		if err == nil || err.Error() != want {
			t.Fatalf("validateBackgrounds(%d bytes) error = %v, want %q", backgroundCap+1, err, want)
		}
	})
	for _, tt := range []struct {
		name string
		data map[string]string
		want string
	}{
		{name: "unknown zone", data: map[string]string{"topbar": valid}, want: "not allowed"},
		{name: "invalid image", data: map[string]string{"canvas": "not-an-image"}, want: "backgrounds[canvas]"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateBackgrounds(&tt.data, "theme[0]"); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validateBackgrounds() error = %v, want substring %q", err, tt.want)
			}
		})
	}
}

func TestValidateBackgroundModes(t *testing.T) {
	valid := imageDataURI("image/png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a})
	backgrounds := map[string]string{"canvas": valid}
	if err := validateBackgroundModes(nil, &backgrounds, "theme[0]"); err != nil {
		t.Fatalf("validateBackgroundModes(nil): %v", err)
	}
	for _, mode := range []string{"tile", "sides", "cover"} {
		modes := map[string]string{"canvas": mode}
		if err := validateBackgroundModes(&modes, &backgrounds, "theme[0]"); err != nil {
			t.Fatalf("validateBackgroundModes(%q): %v", mode, err)
		}
	}
	for _, tt := range []struct {
		name        string
		modes       map[string]string
		backgrounds *map[string]string
		want        string
	}{
		{name: "unknown zone", modes: map[string]string{"nav": "tile"}, backgrounds: &backgrounds, want: "not allowed"},
		{name: "missing image", modes: map[string]string{"canvas": "tile"}, backgrounds: nil, want: "has no image"},
		{name: "empty image", modes: map[string]string{"canvas": "tile"}, backgrounds: func() *map[string]string { v := map[string]string{"canvas": ""}; return &v }(), want: "has no image"},
		{name: "unknown mode", modes: map[string]string{"canvas": "stretch"}, backgrounds: &backgrounds, want: "not a valid mode"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateBackgroundModes(&tt.modes, tt.backgrounds, "theme[0]"); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validateBackgroundModes() error = %v, want substring %q", err, tt.want)
			}
		})
	}
}

func TestValidateNavIcons(t *testing.T) {
	valid := imageDataURI("image/png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a})
	if err := validateNavIcons(nil, "theme[0]"); err != nil {
		t.Fatalf("validateNavIcons(nil): %v", err)
	}
	icons := map[string]string{
		"office": valid, "replies": valid, "tasks": valid, "lore": valid,
		"secrets": valid, "monitor": valid, "guide": valid,
	}
	if err := validateNavIcons(&icons, "theme[0]"); err != nil {
		t.Fatalf("validateNavIcons(valid): %v", err)
	}
	for _, tt := range []struct {
		name string
		data map[string]string
		want string
	}{
		{name: "unknown tab", data: map[string]string{"settings": valid}, want: "not allowed"},
		{name: "invalid image", data: map[string]string{"office": "not-an-image"}, want: "navIcons[office]"},
		{
			name: "one byte past 64 KiB",
			data: map[string]string{"office": imageDataURI("image/png", append([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}, make([]byte, 65537-8)...))},
			want: "theme[0]: navIcons[office] decoded image is too large (max 65536 bytes)",
		},
		{
			name: "a gif",
			data: map[string]string{"office": imageDataURI("image/gif", []byte("GIF89a"))},
			want: `theme[0]: navIcons[office] mime "image/gif" is not an allowed image type (only image/png, image/jpeg, image/webp)`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if err := validateNavIcons(&tt.data, "theme[0]"); err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("validateNavIcons() error = %v, want substring %q", err, tt.want)
			}
		})
	}
}

func TestNavIconKeyAllowedSet(t *testing.T) {
	want := map[string]bool{
		"office": true, "replies": true, "tasks": true, "lore": true,
		"shared_docs": true, "secrets": true, "monitor": true, "guide": true,
	}
	if !reflect.DeepEqual(navIconKeyAllowed, want) {
		t.Fatalf("navIconKeyAllowed = %v, want %v", navIconKeyAllowed, want)
	}
}

func TestNavIconRefusalMessageListsApprovedNavIconKeys(t *testing.T) {
	data := map[string]string{"settings": "not-an-image"}
	err := validateNavIcons(&data, "theme[0]")
	if err == nil {
		t.Fatal("an unknown tab key must be refused")
	}
	want := `theme[0]: nav icon key "settings" is not allowed (only office, replies, tasks, secrets, shared_docs, lore, monitor, guide)`
	if err.Error() != want {
		t.Fatalf("refusal = %q, want %q", err, want)
	}
}

func imageDataURI(mime string, raw []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

// TestAvatarKindSetIsStaffNotMember is the guard that NAMES the site (T-57).
//
// 🔴 WHY IT SPELLS THE SET OUT. The type system cannot help here — Go's map keys
// are strings — so unlike the frontend, where AvatarKind is DERIVED from
// AVATAR_KINDS and writing "member" is a compile error, this side needs one
// assertion that says what the set is. Putting "member" back into
// avatarKindAllowed fails HERE, and the failure names the map and the key rather
// than surfacing as some unrelated theme test going red.
func TestAvatarKindSetIsStaffNotMember(t *testing.T) {
	want := map[string]bool{"staff": true, "outsource": true, "owner": true, "assistant": true}
	if !reflect.DeepEqual(avatarKindAllowed, want) {
		t.Fatalf("avatarKindAllowed = %v, want %v — T-57 renamed the 正職 avatar kind "+
			"`member` to `staff`; putting `member` back here silently strands every "+
			"bundle the migration rewrote", avatarKindAllowed, want)
	}
	if avatarKindAllowed["member"] {
		t.Fatalf("avatarKindAllowed still accepts the retired key \"member\"")
	}
}

// TestAvatarKindRefusalMessageIsDerivedFromTheMap is the structural half: the
// 422 body must not contain a SECOND copy of the set.
//
// Before T-57 the message hard-wrote "(only member, outsource, owner,
// assistant)". Changing the map left that sentence naming a key the server
// refuses, and nothing objected. This test compares the message against the map
// itself, so the two cannot disagree.
func TestAvatarKindRefusalMessageIsDerivedFromTheMap(t *testing.T) {
	data := map[string]string{"robot": "not-an-image"}
	err := validateAvatars(&data, "theme[0]")
	if err == nil {
		t.Fatalf("an unknown avatar kind must be refused")
	}
	for kind := range avatarKindAllowed {
		if !strings.Contains(err.Error(), kind) {
			t.Fatalf("the refusal names %q nowhere: %v — the allowed list in the message "+
				"must be DERIVED from avatarKindAllowed, never retyped", kind, err)
		}
	}
	if strings.Contains(err.Error(), "member") {
		t.Fatalf("the refusal still names the retired key `member`: %v", err)
	}
}

// TestRetiredAvatarKindIsRefusedLegibly — the import side of the hard cut.
//
// 🔴 A 422 IS THE POINT, AND SO IS WHAT IT SAYS. The owner ruled that bundles
// exported before the rename are dead. Dead is acceptable; dying quietly is not,
// and quiet is the DEFAULT here: the read path does not validate avatar kinds, so
// an old key that slips through simply stops painting. This asserts the import
// path refuses it AND tells the reader what happened and what to do.
func TestRetiredAvatarKindIsRefusedLegibly(t *testing.T) {
	valid := imageDataURI("image/png", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a})
	data := map[string]string{"member": valid}
	err := validateAvatars(&data, "theme[0]")
	if err == nil {
		t.Fatalf("a pre-T-57 bundle carrying `member` must be REFUSED, not accepted")
	}
	for _, want := range []string{"member", "staff", "renamed", "older version", "Re-export"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal must say %q so the owner knows why yesterday's file stopped "+
				"working and what to do; got: %v", want, err)
		}
	}
}
