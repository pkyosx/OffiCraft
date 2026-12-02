// themeAvatars.ts — the avatar half of the theme grammar, kept out of
// themeBundleCore.ts so the pre-paint path (which never sees avatars) does not
// carry it. themeBundle.ts composes it back into validateThemeBundle.
import {
  AVATAR_KINDS,
  AVATAR_MIME_WHITELIST,
  AVATAR_STATE_KINDS,
  AVATAR_STATES,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_VALUE_LEN,
  isValidImageValue,
} from "./themeBundleCore";

const AVATAR_KIND_SET = new Set<string>(AVATAR_KINDS);
const AVATAR_STATE_KIND_SET = new Set<string>(AVATAR_STATE_KINDS);

/** The allowed-kind lists as prose, derived from the arrays rather than
 * retyped: a hand-written list goes stale when the set changes and nothing
 * fails. The twins of kindsList() in server/ocserverd/avatar_bundle.go. */
const AVATAR_KINDS_PROSE = [...AVATAR_KINDS].sort().join(", ");
const AVATAR_STATE_KINDS_PROSE = [...AVATAR_STATE_KINDS].sort().join(", ");

/** Retired kind spellings, mapped to their current names. An older bundle
 * carrying `member` is refused by name so the owner can act on it; accepting
 * it would silently paint the built-in glyph instead.
 * Twin of avatarKindRetired in server/ocserverd/avatar_bundle.go. */
const AVATAR_KIND_RETIRED: Record<string, string> = { member: "staff" };

/** The image gate for avatars and their state images (256 KiB, GIF allowed).
 * The twin of validAvatarValue in avatar_bundle.go. */
export function isValidAvatarValue(v: string): boolean {
  return isValidImageValue(v, AVATAR_MIME_WHITELIST, MAX_AVATAR_BYTES, MAX_AVATAR_VALUE_LEN);
}

/** Validate a bundle's optional `avatars` overlay — the twin of the Go
 * validateAvatars. Key ∈ {staff, outsource, owner, assistant} (the
 * retired `member` spelling is refused by name),
 * value ∈ {whitelisted-raster base64 data URI}. Returns an error message, or
 * null when admissible (an absent overlay is admissible). */
export function validateAvatars(avatars: unknown, where = "theme"): string | null {
  if (avatars === undefined || avatars === null) return null;
  if (typeof avatars !== "object" || Array.isArray(avatars)) {
    return `${where}: avatars must be an object`;
  }
  for (const [kind, value] of Object.entries(avatars as Record<string, unknown>)) {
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
 * decodes into. `owner` is refused here: the owner has no activity state. */
export function validateAvatarStates(states: unknown, where = "theme"): string | null {
  if (states === undefined || states === null) return null;
  if (typeof states !== "object" || Array.isArray(states)) {
    return `${where}: avatarStates must be an object`;
  }
  for (const [kind, images] of Object.entries(states as Record<string, unknown>)) {
    const field = `${where}: avatarStates[${kind}]`;
    if (!AVATAR_STATE_KIND_SET.has(kind)) {
      return `${where}: avatarStates kind "${kind}" is not allowed (only ${AVATAR_STATE_KINDS_PROSE})`;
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
