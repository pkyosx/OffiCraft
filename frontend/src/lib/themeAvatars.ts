// themeAvatars.ts — the avatar half of the theme grammar, kept out of
// themeBundleCore.ts so the pre-paint path (which never sees avatars) does not
// carry it. themeBundle.ts composes it back into validateThemeBundle.
import {
  AVATAR_KINDS,
  AVATAR_MIME_WHITELIST,
  AVATAR_STATES,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_VALUE_LEN,
  RETIRED_AVATAR_KIND,
  isValidImageValue,
} from "./themeBundleCore";

const AVATAR_KIND_SET = new Set<string>(AVATAR_KINDS);

/** The allowed-kind list AS PROSE, DERIVED from AVATAR_KINDS rather than
 * retyped (T-57). The refusal message used to hard-write "(only member,
 * outsource, owner, assistant)"; when the set changed, that sentence became a
 * lie and NOTHING failed. Deriving it makes "edit the set, forget the message"
 * unrepresentable — the twin of avatarKindsAllowedList() in
 * server/ocserverd/avatar_bundle.go. */
const AVATAR_KINDS_PROSE = [...AVATAR_KINDS].sort().join(", ");

/** Kinds this product USED to accept, mapped to what they are called today
 * (T-57). A bundle exported before the rename carries `member`. It must be
 * refused — the hard cut was the owner's ruling — but refused in a way the
 * owner can act on, because the alternative failure (accept it, then silently
 * paint the built-in glyph) is the exact bug this rename exists to remove.
 * Twin of avatarKindRetired in server/ocserverd/avatar_bundle.go. */
const AVATAR_KIND_RETIRED: Record<string, string> = { member: "staff" };

/** The image gate for avatars and their state images (256 KiB, GIF allowed).
 * The twin of validAvatarValue in avatar_bundle.go. */
export function isValidAvatarValue(v: string): boolean {
  return isValidImageValue(v, AVATAR_MIME_WHITELIST, MAX_AVATAR_BYTES, MAX_AVATAR_VALUE_LEN);
}

/** Validate a bundle's optional `avatars` overlay (T-16a1 P5; T-ea81) — the
 * twin of the Go validateAvatars. Key ∈ {staff, outsource, assistant} (the
 * retired `member` spelling is refused by name, the removed `owner` key is
 * skipped),
 * value ∈ {whitelisted-raster base64 data URI}. Returns an error message, or
 * null when admissible (an absent overlay is admissible). */
export function validateAvatars(avatars: unknown, where = "theme"): string | null {
  if (avatars === undefined || avatars === null) return null;
  if (typeof avatars !== "object" || Array.isArray(avatars)) {
    return `${where}: avatars must be an object`;
  }
  for (const [kind, value] of Object.entries(avatars as Record<string, unknown>)) {
    if (kind === RETIRED_AVATAR_KIND) continue;
    if (!AVATAR_KIND_SET.has(kind)) {
      const renamedTo = AVATAR_KIND_RETIRED[kind];
      if (renamedTo !== undefined) {
        return `${where}: avatar kind "${kind}" was renamed to "${renamedTo}" — this theme bundle was exported by an older version of OffiCraft and is no longer importable. Re-export it from the theme editor after upgrading, or rename the key by hand (only ${AVATAR_KINDS_PROSE})`;
      }
      return `${where}: avatar kind "${kind}" is not allowed (only ${AVATAR_KINDS_PROSE})`;
    }
    if (typeof value !== "string" || !isValidAvatarValue(value)) {
      return `${where}: avatars[${kind}] is not a valid image — only a base64 data: URI of a PNG / JPEG / WEBP / GIF (≤ 256 KiB) is accepted`;
    }
  }
  return null;
}

const AVATAR_STATE_SET = new Set<string>(AVATAR_STATES);

/** Validate a bundle's optional `avatarStates` overlay — the twin of the Go
 * validateAvatarStates plus the closed ThemeAvatarStateImagesDTO the server
 * decodes into. `owner` is refused here: it never existed in this field. */
export function validateAvatarStates(states: unknown, where = "theme"): string | null {
  if (states === undefined || states === null) return null;
  if (typeof states !== "object" || Array.isArray(states)) {
    return `${where}: avatarStates must be an object`;
  }
  for (const [kind, images] of Object.entries(states as Record<string, unknown>)) {
    const field = `${where}: avatarStates[${kind}]`;
    if (!AVATAR_KIND_SET.has(kind)) {
      return `${where}: avatarStates kind "${kind}" is not allowed (only ${AVATAR_KINDS_PROSE})`;
    }
    if (typeof images !== "object" || images === null || Array.isArray(images)) {
      return `${field} must be an object`;
    }
    for (const [state, value] of Object.entries(images)) {
      if (!AVATAR_STATE_SET.has(state)) {
        return `${field} state "${state}" is not allowed (only ${AVATAR_STATES.join(", ")})`;
      }
      if (typeof value !== "string" || !isValidAvatarValue(value)) {
        return `${field}[${state}] is not a valid image — only a base64 data: URI of a PNG / JPEG / WEBP / GIF (≤ 256 KiB) is accepted`;
      }
    }
  }
  return null;
}

/** Both avatar overlays of one bundle. */
export function validateBundleAvatars(bundle: Record<string, unknown>, where: string): string | null {
  return (
    validateAvatars(bundle.avatars, where) ?? validateAvatarStates(bundle.avatarStates, where)
  );
}
