package main

// Server-side gate for a theme bundle's embedded images (avatars, navIcons,
// backgrounds). Values are base64 `data:` URIs so the picture travels
// inside the bundle on export/import (owner ruling). An image the browser
// renders is an attack surface: only a RASTER whitelist is admitted and the
// magic bytes must match the declared mime — SVG is rejected (it can carry
// <script>/onload → XSS).
//
// Avatar kinds: staff (正職), outsource (外包), owner (the human CEO), assistant
// (a member whose role is assistant). avatarStates takes the member roles only.
//
// Mirrors, rule for rule, the client validator in frontend/src/lib/themeBundle.ts,
// so a bundle rejected offline is rejected online for the identical reason.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// Twin of the client regex. Applied BEFORE base64.StdEncoding.DecodeString,
// which silently skips ASCII whitespace, so the server rejects the identical
// byte the client rejects.
var strictBase64Re = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

// Three (decoded bytes, data-URI length) cap pairs, one per purpose, and they
// must not be merged back into one: a full-viewport background at 64 KiB is
// visibly blurry (owner ruling 2026-08-03), avatars carry animation frames, and
// the nav-icon glyph cap is not to be relaxed. Each value-length cap sits above
// its decoded cap x 4/3 (base64 inflation); the avatar and nav-icon ones are x 1.5.
// The cockpit's file picker enforces the same caps from the values
// bin/gen-shared-values publishes.
const (
	maxAvatarBytes    = 256 * 1024
	maxAvatarValueLen = 384 * 1024

	maxNavIconBytes    = 64 * 1024
	maxNavIconValueLen = 96 * 1024

	maxBackgroundBytes = 1024 * 1024
	// MUST move with maxBackgroundBytes: it runs before the decode, so leaving it
	// at a smaller value cap would reject every large background.
	maxBackgroundValueLen = 1400 * 1024
)

var avatarKindAllowed = map[string]bool{
	"staff": true, "outsource": true, "owner": true, "assistant": true,
}

// The owner has no activity state, so avatarStates has no owner key. Twin of
// AVATAR_STATE_KINDS in frontend/src/lib/themeBundleCore.ts.
var avatarStateKindAllowed = map[string]bool{
	"staff": true, "outsource": true, "assistant": true,
}

// The member activity states (MemberDTO.activity.state) that may carry their
// own avatar image, in a theme bundle's avatarStates and as a member's personal
// state avatar. Twin of AVATAR_STATES in frontend/src/lib/themeBundleCore.ts.
var avatarStates = []string{"idle", "waiting", "busy"}

func isAvatarState(s string) bool {
	for _, st := range avatarStates {
		if st == s {
			return true
		}
	}
	return false
}

// Owner ruling: the member→staff rename is a hard cut (old bundles are not
// migrated), but an old bundle must fail with a message that names the rename,
// not silently fall back to the built-in glyph.
var avatarKindRetired = map[string]string{"member": "staff"}

// Twin of AVATAR_KINDS_PROSE / AVATAR_STATE_KINDS_PROSE in
// frontend/src/lib/themeAvatars.ts.
func kindsList(allowed map[string]bool) string {
	kinds := make([]string, 0, len(allowed))
	for k := range allowed {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	return strings.Join(kinds, ", ")
}

var imageMimeMagic = map[string]func([]byte) bool{
	"image/png": func(b []byte) bool {
		return len(b) >= 8 &&
			b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 &&
			b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A
	},
	"image/jpeg": func(b []byte) bool {
		return len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF
	},
	"image/webp": func(b []byte) bool {
		return len(b) >= 12 &&
			b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' &&
			b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P'
	},
	"image/gif": func(b []byte) bool {
		return len(b) >= 6 && (string(b[:6]) == "GIF87a" || string(b[:6]) == "GIF89a")
	},
}

// GIF is admitted for avatars only: nav icons and backgrounds keep the formats
// their wire descriptions name.
var (
	avatarMimes     = []string{"image/png", "image/jpeg", "image/webp", "image/gif"}
	glyphImageMimes = []string{"image/png", "image/jpeg", "image/webp"}
	backgroundMimes = glyphImageMimes
)

func avatarMimeAllowed(mime string) bool {
	for _, m := range avatarMimes {
		if m == mime {
			return true
		}
	}
	return false
}

func validImageValue(v string, mimes []string, maxDecoded, maxValueLen int) error {
	_, _, err := decodeImageValue(v, mimes, maxDecoded, maxValueLen)
	return err
}

func decodeImageValue(v string, mimes []string, maxDecoded, maxValueLen int) (mime string, raw []byte, err error) {
	if v == "" {
		return "", nil, fmt.Errorf("must not be empty")
	}
	if len(v) > maxValueLen {
		return "", nil, fmt.Errorf("data URI is too long (max %d bytes)", maxValueLen)
	}
	const prefix = "data:"
	if !strings.HasPrefix(v, prefix) {
		return "", nil, fmt.Errorf("must be a base64 data: URI")
	}
	comma := strings.IndexByte(v, ',')
	if comma < 0 {
		return "", nil, fmt.Errorf("must be a base64 data: URI")
	}
	meta := v[len(prefix):comma]
	payload := v[comma+1:]
	if !strings.HasSuffix(meta, ";base64") {
		return "", nil, fmt.Errorf("must be base64-encoded (data:<mime>;base64,...)")
	}
	mime = strings.TrimSuffix(meta, ";base64")
	allowed := false
	for _, m := range mimes {
		allowed = allowed || m == mime
	}
	if !allowed {
		return "", nil, fmt.Errorf(
			"mime %q is not an allowed image type (only %s)", mime, strings.Join(mimes, ", "))
	}
	magic := imageMimeMagic[mime]
	if !strictBase64Re.MatchString(payload) || len(payload)%4 != 0 {
		return "", nil, fmt.Errorf("invalid base64 image data")
	}
	raw, err = base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return "", nil, fmt.Errorf("invalid base64 image data")
	}
	if len(raw) == 0 {
		return "", nil, fmt.Errorf("decoded image is empty")
	}
	if len(raw) > maxDecoded {
		return "", nil, fmt.Errorf("decoded image is too large (max %d bytes)", maxDecoded)
	}
	if !magic(raw) {
		return "", nil, fmt.Errorf(
			"image bytes do not match declared mime %q (magic-byte check failed)", mime)
	}
	return mime, raw, nil
}

func validAvatarValue(v string) error {
	return validImageValue(v, avatarMimes, maxAvatarBytes, maxAvatarValueLen)
}

func validNavIconValue(v string) error {
	return validImageValue(v, glyphImageMimes, maxNavIconBytes, maxNavIconValueLen)
}

func validBackgroundValue(v string) error {
	_, _, err := decodeBackgroundValue(v)
	return err
}

func decodeBackgroundValue(v string) (mime string, raw []byte, err error) {
	return decodeImageValue(v, backgroundMimes, maxBackgroundBytes, maxBackgroundValueLen)
}

func validateAvatars(avatars *map[string]string, where string) error {
	if avatars == nil {
		return nil
	}
	for kind, value := range *avatars {
		if !avatarKindAllowed[kind] {
			if renamedTo, retired := avatarKindRetired[kind]; retired {
				return fmt.Errorf(
					"%s: avatar kind %q was renamed to %q — this theme bundle was exported by an "+
						"older version of OffiCraft and is no longer importable. Re-export it from "+
						"the theme editor after upgrading, or rename the key by hand (only %s)",
					where, kind, renamedTo, kindsList(avatarKindAllowed))
			}
			return fmt.Errorf(
				"%s: avatar kind %q is not allowed (only %s)", where, kind, kindsList(avatarKindAllowed))
		}
		if err := validAvatarValue(value); err != nil {
			return fmt.Errorf("%s: avatars[%s] %v", where, kind, err)
		}
	}
	return nil
}

// Published to the cockpit by bin/gen-shared-values; the order is the nav tab
// order there. "guide" has no nav tab any more but stays allowed: dropping it would 422
// every existing theme pack that carries a guide icon.
var navIconKeys = []string{
	"office", "replies", "tasks", "secrets", "shared_docs", "lore", "monitor", "guide",
}

var navIconKeyAllowed = func() map[string]bool {
	allowed := make(map[string]bool, len(navIconKeys))
	for _, key := range navIconKeys {
		allowed[key] = true
	}
	return allowed
}()

// Only the outer `canvas` zone: topbar / nav / main sit under text, and text
// over a busy tiled pattern has no readability guarantee.
var backgroundKeyAllowed = map[string]bool{"canvas": true}

func validateBackgrounds(backgrounds *map[string]string, where string) error {
	if backgrounds == nil {
		return nil
	}
	for key, value := range *backgrounds {
		if !backgroundKeyAllowed[key] {
			return fmt.Errorf(
				"%s: background zone %q is not allowed (only canvas)", where, key)
		}
		if err := validBackgroundValue(value); err != nil {
			return fmt.Errorf("%s: backgrounds[%s] %v", where, key, err)
		}
	}
	return nil
}

// `tile` is the default for an unlisted zone. `sides` is not mirrored — a theme
// wanting symmetry bakes it into the image (owner 2026-07-27). `cover`'s
// readability risk was accepted by the owner (rc-f0e23286d75e).
var backgroundModeAllowed = map[string]bool{"tile": true, "sides": true, "cover": true}

func validateBackgroundModes(
	modes *map[string]string, backgrounds *map[string]string, where string,
) error {
	if modes == nil {
		return nil
	}
	for key, value := range *modes {
		if !backgroundKeyAllowed[key] {
			return fmt.Errorf(
				"%s: background zone %q is not allowed (only canvas)", where, key)
		}
		if backgrounds == nil || (*backgrounds)[key] == "" {
			return fmt.Errorf(
				"%s: backgroundModes[%s] has no image in backgrounds[%s]",
				where, key, key)
		}
		if !backgroundModeAllowed[value] {
			return fmt.Errorf(
				"%s: backgroundModes[%s] %q is not a valid mode (only tile, sides, cover)",
				where, key, value)
		}
	}
	return nil
}

func validateNavIcons(navIcons *map[string]string, where string) error {
	if navIcons == nil {
		return nil
	}
	for key, value := range *navIcons {
		if !navIconKeyAllowed[key] {
			return fmt.Errorf(
				"%s: nav icon key %q is not allowed (only %s)", where, key, strings.Join(navIconKeys, ", "))
		}
		if err := validNavIconValue(value); err != nil {
			return fmt.Errorf("%s: navIcons[%s] %v", where, key, err)
		}
	}
	return nil
}

// UnmarshalJSON refuses null where the generated *string fields would read it
// as "absent": the cockpit validator refuses it, as both sides do for avatars.
// It decodes strictly itself, because a custom unmarshaler does not inherit the
// caller's DisallowUnknownFields.
func (d *ThemeAvatarStateImagesDTO) UnmarshalJSON(raw []byte) error {
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return errors.New("avatarStates: a role's state images must be an object, not null")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	for state, value := range fields {
		if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return fmt.Errorf("avatarStates: state %q must be an image, not null", state)
		}
	}
	type plain ThemeAvatarStateImagesDTO
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode((*plain)(d))
}

// Unknown state keys and null values never reach here: UnmarshalJSON above
// refuses them on every path that decodes a bundle.
func validateAvatarStates(states *map[string]ThemeAvatarStateImagesDTO, where string) error {
	if states == nil {
		return nil
	}
	for kind, images := range *states {
		if !avatarStateKindAllowed[kind] {
			return fmt.Errorf(
				"%s: avatarStates kind %q is not allowed (only %s)", where, kind, kindsList(avatarStateKindAllowed))
		}
		for _, entry := range []struct {
			state string
			value *string
		}{{"idle", images.Idle}, {"waiting", images.Waiting}, {"busy", images.Busy}} {
			if entry.value == nil {
				continue
			}
			if err := validAvatarValue(*entry.value); err != nil {
				return fmt.Errorf("%s: avatarStates[%s][%s] %v", where, kind, entry.state, err)
			}
		}
	}
	return nil
}
