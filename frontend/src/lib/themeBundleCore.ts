// themeBundleCore.ts — T-16a1 P2 (split out of themeBundle.ts): the client-side theme-bundle validator, the
// character-for-character twin of the server grammar (server/ocserverd/
// theme_bundle.go). It is the SINGLE client implementation shared by the import
// UI (P2b), the theme picker (P2b), and the mock API's PATCH parity check — so
// a bundle rejected offline is rejected online for the identical reason.
//
// The security boundary is the colour VALUE. A bundle is applied via
// element.style.setProperty(name, value) — never concatenated into a stylesheet
// — but we still admit only CONCRETE colours through a strict allowlist grammar
// and constrain the token NAME to the generated theme.css whitelist.

import { THEME_COLOR_TOKENS } from "../styles/themeTokens.generated";
import { SEASONAL_SCHEDULE, seasonalThemeIds } from "./seasonalSchedule";
import {
  THEME_FONT_TOKENS,
  SAFE_FONT_FAMILIES,
} from "../styles/themeFonts.generated";

/** One owner-authored theme colour bundle (mirrors ThemeBundleDTO). `wording`
 * is an OPTIONAL per-language message-key text-override overlay (T-16a1 P3).
 * `fonts` is an OPTIONAL --font-* → safe-family-stack overlay (T-16a1 P4). */
export interface ThemeBundle {
  id: string;
  name: string;
  colors: Record<string, string>;
  wording?: Record<string, Record<string, string>>;
  fonts?: Record<string, string>;
  /** Optional per-role avatar images (T-16a1 P5; extended per role in T-ea81).
   * Each value is an EMBEDDED image as a base64 `data:` URI so the picture
   * travels inside the bundle on export/import. `staff` = 一般正職 (T-57: this
   * key was called `member` until the rename; a bundle carrying the old key is
   * REFUSED, not silently defaulted), `outsource`
   * = 外包, `assistant` = a member whose role is assistant (e.g. Mira). An
   * `owner` key (the removed CEO avatar) is skipped, never kept. Absent → the
   * built-in avatar glyph is used (office never degrades). */
  avatars?: Partial<Record<AvatarKind, string>>;
  /** Optional per-activity-state images for the same roles, under the same
   * image rules. A missing state shows that role's `avatars` image. */
  avatarStates?: Partial<Record<AvatarKind, Partial<Record<AvatarState, string>>>>;
  /** Optional per-nav-tab icon images. Each value is an EMBEDDED base64 data:
   * URI replacing that tab's built-in icon. An omitted key keeps the built-in
   * icon (office never degrades). */
  navIcons?: Partial<Record<NavIconKey, string>>;
  /** Optional background images for the cockpit chrome (T-081b). Keyed on the
   * ZONE the image tiles across — a CLOSED set holding exactly `canvas`, the
   * OUTERMOST canvas beside the centred content column. Each value is an
   * EMBEDDED base64 `data:` URI laid on top of the solid `--color-bg`, which
   * still shows wherever the image does not. Absent → plain colour, exactly as
   * before this field existed. */
  backgrounds?: Partial<Record<BackgroundKey, string>>;
  /** Optional per-zone display mode for the `backgrounds` images (T-081b) —
   * `tile` (repeat over both axes; the behaviour that predates this field, and
   * the default for any zone omitted here), `sides` (one copy pinned against
   * each viewport edge) or `cover` (one copy scaled to fill the viewport).
   * Absent → every zone tiles, so an older bundle renders identically. */
  backgroundModes?: Partial<Record<BackgroundKey, BackgroundMode>>;
}

/** The roles an avatars overlay may key on (正職 / 外包 / assistant) —
 * the character-for-character twin of the Go avatarKindAllowed set (T-ea81).
 * T-57 renamed the 正職 key `member` → `staff`; because `AvatarKind` is derived
 * from THIS array, writing `kind: "member"` anywhere else in the tree is a
 * COMPILE ERROR rather than a silently-missing image. */
export const AVATAR_KINDS = ["staff", "outsource", "assistant"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/** The removed CEO avatar's key. Older bundles still carry it; it is skipped on
 * every way in rather than refused — twin of retiredAvatarKind in
 * server/ocserverd/avatar_bundle.go. */
export const RETIRED_AVATAR_KIND = "owner";

/** The member activity states (MemberDTO.activity.state) that may carry their
 * own avatar image — twin of avatarStates in server/ocserverd/avatar_bundle.go. */
export const AVATAR_STATES = ["idle", "waiting", "busy"] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

/** The nav tabs a navIcons overlay may key on. The Go allowlist is covered by
 * the frontend parity test. ⚠️ "guide" has no tab any more (the guide lives in
 * Settings) but must stay accepted on both sides: packs that carry a guide icon
 * would otherwise fail to import. */
export const NAV_ICON_KEYS = [
  "office",
  "replies",
  "tasks",
  "secrets",
  "shared_docs",
  "lore",
  "monitor",
  "guide",
] as const;
export type NavIconKey = (typeof NAV_ICON_KEYS)[number];
/** The navIcons keys that still have a nav tab to draw on. */
export type NavTabKey = Exclude<NavIconKey, "guide">;
export const NAV_TAB_KEYS: readonly NavTabKey[] = NAV_ICON_KEYS.filter(
  (key): key is NavTabKey => key !== "guide",
);

/** The chrome zones a backgrounds overlay may key on — the twin of the Go
 * backgroundKeyAllowed set (T-081b). DELIBERATELY just the outermost canvas:
 * the topbar / nav / main zones sit under text, and text over a busy tiled
 * pattern has no readability guarantee, so they are not opened up. Keying on
 * the zone (rather than a bare image string) is what makes that rule
 * structural — a bundle asking for `backgrounds.topbar` is rejected by name. */
export const BACKGROUND_KEYS = ["canvas"] as const;
export type BackgroundKey = (typeof BACKGROUND_KEYS)[number];

/** The display modes a background image may be laid down with — the twin of the
 * Go backgroundModeAllowed set (T-081b). `tile` repeats it over both axes (the
 * only behaviour that existed before this field, hence the default); `sides`
 * pins ONE copy against each viewport edge for art that reads as a pair of
 * standing objects rather than a texture (not mirrored — a theme wanting
 * symmetry bakes it into the image, owner 2026-07-27); `cover` scales one copy
 * to fill the whole viewport, for a single scene the cockpit floats on.
 *
 * ⚠️ `cover` is only VISIBLE where a theme also makes the chrome zones
 * (--color-topbar-bg / --color-nav-bg / --color-main-bg) translucent — the
 * colour grammar already admits #RRGGBBAA and rgba(), so that needs no new field.
 * That is also where its risk lives: those zones sit under text, and text over
 * a picture has no readability guarantee (owner accepted this on rc-f0e23286d75e). */
export const BACKGROUND_MODES = ["tile", "sides", "cover"] as const;
export type BackgroundMode = (typeof BACKGROUND_MODES)[number];
export const DEFAULT_BACKGROUND_MODE: BackgroundMode = "tile";

export const MAX_COLOR_VALUE_LEN = 64;
export const MIN_THEME_COLORS = 1;
export const MAX_THEME_COLORS = 200;
export const MAX_CUSTOM_THEMES = 100;
export const MAX_THEME_NAME_LEN = 80;

// Wording overlay bound — the twin of maxWordingValueLen in
// server/ocserverd/wording_bundle.go.
export const MAX_WORDING_VALUE_LEN = 200;

// Font overlay bound (T-16a1 P4) — the twin of maxFontValueLen in
// server/ocserverd/font_bundle.go. A font value is a whole family stack; the
// longest curated stack fits comfortably, so anything longer is only ever an
// injection attempt. Membership in the SAFE stack set is the real gate; this
// cap is a cheap pre-filter mirrored on the server.
export const MAX_FONT_VALUE_LEN = 128;

// Image bounds — the twins of the Go constants in
// server/ocserverd/avatar_bundle.go. Each purpose gets a PAIR: the DECODED byte
// cap, and a raw data-URI string cap above base64's ~4/3 inflation (x 1.5 for
// avatars and nav icons) applied BEFORE decoding as a cheap pre-filter.
//
// The three pairs are deliberately different and must not be tidied back into
// one: a nav icon is a 30–40 px glyph, where 64 KiB is already generous; an
// avatar may be animated, so it gets 256 KiB; a canvas background is stretched
// or tiled across the WHOLE viewport, where 64 KiB reads as visibly blurry
// (owner ruling 2026-08-03). Relaxing one purpose must NOT relax another.
//
// bin/tests/fixtures/image-cap-cases.tsv is read by imageCap.test.ts here;
// nothing in Go reads it, so drift against the Go side is not caught.
export const MAX_AVATAR_BYTES = 256 * 1024;
export const MAX_AVATAR_VALUE_LEN = 384 * 1024;
export const MAX_NAV_ICON_BYTES = 64 * 1024;
export const MAX_NAV_ICON_VALUE_LEN = 96 * 1024;
export const MAX_BACKGROUND_BYTES = 1024 * 1024;
// It MUST move with MAX_BACKGROUND_BYTES: it is checked before the decode, so
// leaving it at a smaller value cap would reject every large background and
// the decoded cap would never be reached.
export const MAX_BACKGROUND_VALUE_LEN = 1400 * 1024;

/** The closed RASTER mime whitelist an avatar image may declare (theme avatars,
 * their state images, and a member's personal avatars). SVG (image/svg+xml) is
 * DELIBERATELY absent — it can carry <script>/onload (XSS). */
export const AVATAR_MIME_WHITELIST = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
/** Nav icons and backgrounds: the avatar whitelist without GIF. */
export const GLYPH_IMAGE_MIME_WHITELIST = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

/** The built-in themes in picker order, each a block in styles/theme.css whose
 * colours are generated from themes/<id>.theme.json (scripts/gen-builtin-themes.mjs).
 * `nameKey` / `shortKey` are its full and timeline names in the locales'
 * themeIdentity subtree. */
export const BUILTIN_THEMES = [
  { id: "office", nameKey: "office", shortKey: "officeShort" },
  { id: "office-light", nameKey: "officeLight", shortKey: "officeLightShort" },
] as const;
export type BuiltinThemeId = (typeof BUILTIN_THEMES)[number]["id"];

export const BUILTIN_THEME_IDS: readonly BuiltinThemeId[] = BUILTIN_THEMES.map((b) => b.id);

/** Built-in themes shipped as whole bundles (themes/<id>.theme.json, loaded
 * lazily by lib/bundledBuiltinThemes.ts) rather than as theme.css blocks: they
 * carry images, so they paint like a custom theme over the office base. The
 * server accepts them wherever it accepts a built-in (displayThemeAllowed). */
export const BUNDLED_BUILTIN_THEMES = [
  { id: "modern-office-desk-day", nameKey: "deskDay", shortKey: "deskDayShort" },
  { id: "modern-office-desk-dusk", nameKey: "deskDusk", shortKey: "deskDuskShort" },
  { id: "modern-office-desk-night", nameKey: "deskNight", shortKey: "deskNightShort" },
] as const;
export type BundledBuiltinThemeId = (typeof BUNDLED_BUILTIN_THEMES)[number]["id"];

/** Every built-in, in picker order: the theme.css ones, then the bundled ones. */
export const PICKER_BUILTIN_THEMES = [...BUILTIN_THEMES, ...BUNDLED_BUILTIN_THEMES] as const;

/** The ids a NEW custom bundle (created or imported) must not take: the
 * built-in themes and every seasonal theme in the schedule. Only the built-in
 * half is enforced by the server (reservedThemeIDs in
 * server/ocserverd/theme_bundle.go), so an existing theme stored under a
 * seasonal id stays editable. */
export const RESERVED_THEME_IDS: readonly string[] = [
  ...BUILTIN_THEME_IDS,
  ...BUNDLED_BUILTIN_THEMES.map((b) => b.id),
  ...SEASONAL_SCHEDULE.flatMap((e) => [e.id, ...seasonalThemeIds(e)]),
];

/** A theme.css built-in: painted by <html data-theme>, no bundle. */
export function isBuiltinTheme(v: string): v is BuiltinThemeId {
  return (BUILTIN_THEME_IDS as readonly string[]).includes(v);
}

export function isBundledBuiltinTheme(v: string): v is BundledBuiltinThemeId {
  return BUNDLED_BUILTIN_THEMES.some((b) => b.id === v);
}

/** The override languages a wording overlay may key on. */
export const WORDING_LANGS = ["zh", "en"] as const;

const THEME_TOKEN_SET = new Set<string>(THEME_COLOR_TOKENS);
// Font whitelists (T-16a1 P4): the --font-* token names and the CLOSED set of
// safe family-stack values — the character-for-character twin of the Go maps in
// theme_fonts_gen.go.
const THEME_FONT_TOKEN_SET = new Set<string>(THEME_FONT_TOKENS);
const SAFE_FONT_STACK_SET = new Set<string>(SAFE_FONT_FAMILIES.map((f) => f.stack));

// The colour-value allowlist grammar (anchored full-match) — identical to the
// Go regexps. Concrete colours only: hex / rgb(a) / hsl(a) / transparent.
const COLOR_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_RGB_RE = /^rgba?\(\s*[0-9.,%/\s]+\)$/;
// hsl()/hsla(): rgb() char set plus the angle-unit letters {d,e,g,r,a,t,u,n}
// (deg/grad/rad/turn) on the hue — a closed set that cannot form url/var/
// expression/color-mix/javascript (all need a paren or colon this class forbids).
const COLOR_HSL_RE = /^hsla?\(\s*[0-9.,%/\sdegratun]+\)$/;
export const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;

// Structure-breaking substrings a concrete colour can never legitimately hold.
// The grammar already rejects them; this yields a SPECIFIC "you pasted CSS" error.
const COLOR_INJECTION_MARKERS = [
  "url(", "expression(", "var(", "color-mix(", "image(", "element(",
  "javascript:", "/*", "*/", ";", "{", "}", "<", ">", "@", "\\", "`", "\n", "\r",
];

/** Whether v is an admissible concrete colour value. */
export function isValidColorValue(v: string): boolean {
  if (v === "" || v.length > MAX_COLOR_VALUE_LEN) return false;
  for (const m of COLOR_INJECTION_MARKERS) {
    if (v.includes(m)) return false;
  }
  if (v === "transparent") return true;
  return COLOR_HEX_RE.test(v) || COLOR_RGB_RE.test(v) || COLOR_HSL_RE.test(v);
}

// Structure-breaking substrings a font-family stack can never legitimately
// hold — the same defence-in-depth pass colours get. A font value is admitted
// only by EXACT membership in SAFE_FONT_STACK_SET (a closed allowlist), so a
// value that reaches setProperty is already safe; this second pass exists so a
// smuggled value (`url(`, `@font-face`, `;}`, `javascript:`, …) is rejected with
// a SPECIFIC error before the membership check, mirroring colorInjectionMarkers.
const FONT_INJECTION_MARKERS = [
  "url(", "expression(", "var(", "javascript:", "/*", "*/",
  ";", "{", "}", "<", ">", "@", "\\", "`", "\n", "\r", "(",
];

/** Whether v is an admissible font value: a member of the CLOSED safe-family
 * stack allowlist, with no CSS-structure characters (defence in depth). */
export function isValidFontValue(v: string): boolean {
  if (v === "" || v.length > MAX_FONT_VALUE_LEN) return false;
  for (const m of FONT_INJECTION_MARKERS) {
    if (v.includes(m)) return false;
  }
  return SAFE_FONT_STACK_SET.has(v);
}

/** Validate a bundle's optional `fonts` overlay (T-16a1 P4) — the twin of the
 * Go validateFonts. Key ∈ {--font-* token whitelist}, value ∈ {safe family
 * stack allowlist}. Returns an error message, or null when admissible (an
 * absent overlay is admissible). */
export function validateFonts(fonts: unknown, where = "theme"): string | null {
  if (fonts === undefined || fonts === null) return null;
  if (typeof fonts !== "object" || Array.isArray(fonts)) {
    return `${where}: fonts must be an object`;
  }
  for (const [token, value] of Object.entries(fonts as Record<string, unknown>)) {
    if (!THEME_FONT_TOKEN_SET.has(token)) {
      return `${where}: "${token}" is not a theme font token (only --font-sans / --font-title)`;
    }
    if (typeof value !== "string" || !isValidFontValue(value)) {
      return `${where}: "${token}" has an invalid font value — only a safe built-in font family may be chosen`;
    }
  }
  return null;
}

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
const NAV_ICON_KEY_SET = new Set<string>(NAV_ICON_KEYS);
const BACKGROUND_KEY_SET = new Set<string>(BACKGROUND_KEYS);
const BACKGROUND_MODE_SET = new Set<string>(BACKGROUND_MODES);

// Magic-byte predicates over the DECODED image bytes — the twin of
// avatarMimeMagic in avatar_bundle.go. Each whitelisted mime must begin with
// its format's signature, so a value that declares one mime but carries another
// (e.g. a script-bearing SVG behind a png claim) is rejected.
const AVATAR_MIME_MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  "image/png": (b) =>
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  // JPEG: FF D8 FF
  "image/jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  // WEBP: "RIFF" .... "WEBP"
  "image/webp": (b) =>
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  // GIF: "GIF87a" or "GIF89a"
  "image/gif": (b) =>
    b.length >= 6 &&
    b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 &&
    (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61,
};

/** Decode a strict-standard base64 string to bytes, or null when it is not
 * valid base64. Uses atob (browser + modern Node/jsdom) then re-encodes to
 * confirm the round-trip (atob is lenient; a strict compare rejects stray
 * characters / bad padding the Go decoder would also reject). */
function decodeBase64(s: string): Uint8Array | null {
  // Strict standard base64: A–Z a–z 0–9 + / with mandatory padding to a
  // multiple of 4. Reject anything else BEFORE atob (which is lenient).
  if (s.length === 0 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) {
    return null;
  }
  try {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Whether v is an admissible embedded image at the given size caps: a
 * `data:image/<whitelisted mime>;base64,<base64>` URI that decodes within
 * maxDecoded bytes, whose raw string is at most maxValueLen bytes, and whose
 * magic bytes match the declared mime. The twin of validImageValue in
 * avatar_bundle.go (the security boundary — this is a new attack surface, an
 * image the browser renders). Everything but the two caps is shared by every
 * purpose; only "how big" is per-purpose (T-72da). */
export function isValidImageValue(
  v: string,
  mimes: readonly string[],
  maxDecoded: number,
  maxValueLen: number
): boolean {
  if (v === "" || v.length > maxValueLen) return false;
  if (!v.startsWith("data:")) return false;
  const comma = v.indexOf(",");
  if (comma < 0) return false;
  const meta = v.slice("data:".length, comma); // "image/png;base64"
  const payload = v.slice(comma + 1);
  if (!meta.endsWith(";base64")) return false;
  const mime = meta.slice(0, -";base64".length);
  if (!mimes.includes(mime)) return false;
  const bytes = decodeBase64(payload);
  if (bytes === null || bytes.length === 0 || bytes.length > maxDecoded) {
    return false;
  }
  return AVATAR_MIME_MAGIC[mime]?.(bytes) ?? false;
}

/** The image gate for avatars and their state images (256 KiB, GIF allowed).
 * The twin of validAvatarValue in avatar_bundle.go. */
export function isValidAvatarValue(v: string): boolean {
  return isValidImageValue(v, AVATAR_MIME_WHITELIST, MAX_AVATAR_BYTES, MAX_AVATAR_VALUE_LEN);
}

/** The image gate for nav icons (64 KiB, no GIF). The twin of validNavIconValue
 * in avatar_bundle.go. */
export function isValidNavIconValue(v: string): boolean {
  return isValidImageValue(v, GLYPH_IMAGE_MIME_WHITELIST, MAX_NAV_ICON_BYTES, MAX_NAV_ICON_VALUE_LEN);
}

/** The same image gate at the BACKGROUND caps (1 MiB) — only `backgrounds`
 * values come through here. The twin of validBackgroundValue in
 * avatar_bundle.go. See the const block for why a full-viewport image is
 * allowed more room than a 30–40 px glyph. */
export function isValidBackgroundValue(v: string): boolean {
  return isValidImageValue(
    v,
    GLYPH_IMAGE_MIME_WHITELIST,
    MAX_BACKGROUND_BYTES,
    MAX_BACKGROUND_VALUE_LEN
  );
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

/** Validate a bundle's optional `navIcons` overlay (T-ea81) — the twin of the
 * Go validateNavIcons. Keys come from NAV_ICON_KEYS; values use the same
 * whitelisted-raster base64 data-URI gate as avatars. */
export function validateNavIcons(navIcons: unknown, where = "theme"): string | null {
  if (navIcons === undefined || navIcons === null) return null;
  if (typeof navIcons !== "object" || Array.isArray(navIcons)) {
    return `${where}: navIcons must be an object`;
  }
  for (const [key, value] of Object.entries(navIcons as Record<string, unknown>)) {
    if (!NAV_ICON_KEY_SET.has(key)) {
      return `${where}: nav icon key "${key}" is not allowed (only ${NAV_ICON_KEYS.join(", ")})`;
    }
    if (typeof value !== "string" || !isValidNavIconValue(value)) {
      return `${where}: navIcons[${key}] is not a valid image — only a base64 data: URI of a PNG / JPEG / WEBP (≤ 64 KiB) is accepted`;
    }
  }
  return null;
}

/** Validate a bundle's optional `backgrounds` overlay (T-081b) — the twin of the
 * Go validateBackgrounds. Key ∈ {canvas}, value ∈ {whitelisted-raster base64
 * data URI via isValidBackgroundValue: the nav-icon mime allowlist, SVG refusal
 * and magic-byte check — the security boundary — at the 1 MiB decoded cap.
 *
 * Returns an error message, or null when admissible (an absent overlay is
 * admissible). */
export function validateBackgrounds(backgrounds: unknown, where = "theme"): string | null {
  if (backgrounds === undefined || backgrounds === null) return null;
  if (typeof backgrounds !== "object" || Array.isArray(backgrounds)) {
    return `${where}: backgrounds must be an object`;
  }
  for (const [key, value] of Object.entries(backgrounds as Record<string, unknown>)) {
    if (!BACKGROUND_KEY_SET.has(key)) {
      return `${where}: background zone "${key}" is not allowed (only canvas)`;
    }
    if (typeof value !== "string" || !isValidBackgroundValue(value)) {
      return `${where}: backgrounds[${key}] is not a valid image — only a base64 data: URI of a PNG / JPEG / WEBP (≤ 1 MiB) is accepted`;
    }
  }
  return null;
}

/** Validate a bundle's optional `backgroundModes` map (T-081b) — the twin of the
 * Go validateBackgroundModes. Key ∈ the SAME zone set as backgrounds and must
 * carry an image there (a mode on an imageless zone paints nothing, so it is a
 * mistake worth naming rather than ignoring); value ∈ {tile, sides}. An absent
 * map means every zone tiles, which is what the field's absence has always
 * meant. */
export function validateBackgroundModes(
  modes: unknown,
  backgrounds: unknown,
  where = "theme"
): string | null {
  if (modes === undefined || modes === null) return null;
  if (typeof modes !== "object" || Array.isArray(modes)) {
    return `${where}: backgroundModes must be an object`;
  }
  const images = (backgrounds ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(modes as Record<string, unknown>)) {
    if (!BACKGROUND_KEY_SET.has(key)) {
      return `${where}: background zone "${key}" is not allowed (only canvas)`;
    }
    if (typeof images[key] !== "string" || images[key] === "") {
      return `${where}: backgroundModes[${key}] has no image in backgrounds[${key}]`;
    }
    if (typeof value !== "string" || !BACKGROUND_MODE_SET.has(value)) {
      return `${where}: backgroundModes[${key}] is not a valid mode (only tile, sides, cover)`;
    }
  }
  return null;
}

export function runeCount(s: string): number {
  return [...s].length;
}

/** Whether a rune is a control character (Unicode Cc: 0x00-0x1F, 0x7F-0x9F) —
 * mirrors Go's unicode.IsControl, used to reject newlines / control chars in a
 * wording value. */
export function hasControlChar(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  }
  return false;
}

/** The character CLASSES a theme display name may not carry, expressed as
 * Unicode general categories rather than as a hand-listed set of codepoints
 * (T-081b review round 4, SHOULD-C). Round 3 listed six zero-width codepoints
 * and every unlisted member of the SAME categories walked straight through:
 * U+00AD SOFT HYPHEN and U+180E and the U+E00xx TAG block (all Cf, like the
 * ZWSP that WAS listed), U+2028/U+2029 (Zl/Zp), U+00A0 / U+1680 / U+3000 (Zs).
 * Each of them is invisible in the rendered name, so two names that look
 * identical on screen can differ in bytes — which is how bad data gets in.
 *
 *   Cc control · Cf format (bidi marks, ZWSP/ZWNJ/ZWJ, WORD JOINER, BOM,
 *   SOFT HYPHEN, the TAG block) · Co private use · Cs surrogate ·
 *   Zl line separator · Zp paragraph separator
 *
 * Zs (space separator) is NOT here — it is NORMALISED to U+0020 instead, see
 * normalizeThemeSpaces (T-081b review round 4 recheck, SHOULD-3). Rejecting it
 * blocked 「深海　之夜」, which is simply what a Chinese IME in full-width mode
 * emits when the user presses the space bar, and told them so in a message
 * written for implementers. Normalising loses nothing on the security side —
 * 「　辦公室　」 still fails, now against the reserved-name rule that names the
 * actual reason — and keeps the legitimate names.
 *
 * DELIBERATELY NOT REJECTED: the variation selectors (U+FE0F & co., category
 * Mn). They are zero-width, but they are also how a legitimate emoji name is
 * spelled (「Heart ❤️」), and Mn holds every combining accent besides — banning
 * the category would reject ordinary Vietnamese, Hebrew-with-points and
 * Devanagari names. Letting them through is a deliberately accepted cost, and
 * the reason IS the sentence above — a zero-width rune is not hostile when the
 * same category is how legitimate names in three writing systems are spelled.
 *
 * The `u` flag + property escapes make this the SAME table the engine ships,
 * not a third hand-kept list; the Go twin (hasInvisibleNameRune in
 * server/ocserverd/theme_bundle.go) reads the same categories out of the
 * standard library's `unicode` package, and themeName.parity.test.ts feeds both ends
 * the same 61 names and fails on ANY divergence — including one caused by the
 * two runtimes shipping different Unicode versions. */
const INVISIBLE_NAME_CLASS_RE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Whether s carries a character from one of the rejected classes. The twin of
 * the Go hasInvisibleNameRune. */
function hasInvisibleNameRune(s: string): boolean {
  for (const ch of s) {
    if (INVISIBLE_NAME_CLASS_RE.test(ch)) return true;
  }
  return false;
}

/** Every space separator folded onto U+0020 — the FIRST thing done to a name,
 * before it is trimmed, measured or compared against a built-in's.
 *
 * U+3000 IDEOGRAPHIC SPACE, U+00A0 NO-BREAK SPACE and the rest of Zs are
 * ordinary spaces as far as a human reading the name is concerned, so treating
 * them as one is what makes both halves come out right: 「深海　之夜」 is accepted
 * and stored as an ordinary two-word name, while 「　辦公室　」 collapses onto
 * 「辦公室」 and is refused BY THE RESERVED-NAME RULE, which can say so.
 *
 * The twin of the Go normalizeThemeSpaces. */
const SPACE_SEPARATOR_RE = /\p{Zs}/gu;

function normalizeThemeSpaces(s: string): string {
  return s.replace(SPACE_SEPARATOR_RE, " ");
}

// The edge trim is ASCII-only — deliberately not `.trim()`, whose ECMAScript
// WhiteSpace set differs from Go's unicode.IsSpace (U+FEFF, U+0085), which is
// how the two validators came to decide name length — and name identity — on
// different strings. An explicit ASCII set is identical BY CONSTRUCTION on both
// sides, and it stays EXHAUSTIVE because normalizeThemeSpaces runs first: every
// non-ASCII space has already become U+0020, and every non-ASCII whitespace that
// is NOT a space (Zl/Zp, U+0085, U+FEFF) is rejected outright. Nothing is left
// for the two languages to disagree about. The twin of the Go trimThemeName.
const ASCII_SPACE_EDGES_RE = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g;

/** EXPORTED for its own unit test, not for call sites: it decides the LENGTH
 * verdict on both ends of the wire, and nothing observable through
 * validateThemeBundle can tell `.trim()` from the explicit ASCII set (they
 * differ only on U+0085 / U+FEFF, which hasInvisibleNameRune rejects first). So
 * the two sides' agreement is pinned on the normaliser itself, against the twin
 * table in server/ocserverd/theme_bundle_test.go. */
export function trimThemeName(s: string): string {
  return normalizeThemeSpaces(s).replace(ASCII_SPACE_EDGES_RE, "");
}

/** Validate one bundle. Returns an error message, or null when admissible.
 * `skipped` is the same warning channel validateWording documents: unrecognised
 * wording codes are dropped and named here, never turned into an error. */
export type WordingValidator = (
  wording: unknown,
  where?: string,
  skipped?: string[]
) => string | null;

/** Older theme files, stored themes and cached paint records still carry these
 * colours. They are skipped rather than refused (the server does the same), so
 * those files keep importing and those records keep painting. */
export const RETIRED_THEME_COLOR_TOKENS: ReadonlySet<string> = new Set([
  "--color-logo-grad-from",
  "--color-logo-grad-to",
]);

/** `avatars` without the removed CEO key, or undefined when nothing is left. */
export function withoutRetiredAvatarKind(
  avatars: Partial<Record<string, string>> | undefined
): Partial<Record<AvatarKind, string>> | undefined {
  if (avatars === undefined) return undefined;
  const kept = Object.fromEntries(
    Object.entries(avatars).filter(([kind]) => kind !== RETIRED_AVATAR_KIND)
  ) as Partial<Record<AvatarKind, string>>;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

export function withoutRetiredThemeColors(
  colors: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(colors).filter(([token]) => !RETIRED_THEME_COLOR_TOKENS.has(token))
  );
}

export function validateThemeBundleWith(
  b: unknown,
  where: string,
  skipped: string[] | undefined,
  validateWordingFn: WordingValidator | null,
  { allowBundledBuiltinId = false }: { allowBundledBuiltinId?: boolean } = {}
): string | null {
  if (typeof b !== "object" || b === null) {
    return `${where}: must be an object`;
  }
  const bundle = b as Record<string, unknown>;
  if (typeof bundle.id !== "string" || !THEME_ID_RE.test(bundle.id)) {
    return `${where}: id must match ^[a-z0-9][a-z0-9-]{1,63}$`;
  }
  if (isBuiltinTheme(bundle.id) || (isBundledBuiltinTheme(bundle.id) && !allowBundledBuiltinId)) {
    return `${where}: id "${bundle.id}" is reserved for a built-in theme`;
  }
  if (typeof bundle.name !== "string") {
    return `${where}: name must be a string`;
  }
  const n = runeCount(trimThemeName(bundle.name));
  if (n < 1 || n > MAX_THEME_NAME_LEN) {
    return `${where}: name must be 1..${MAX_THEME_NAME_LEN} characters after trimming`;
  }
  if (hasInvisibleNameRune(bundle.name)) {
    return `${where}: name must not contain control, formatting, private-use, surrogate or line/paragraph separator characters`;
  }
  if (
    typeof bundle.colors !== "object" ||
    bundle.colors === null ||
    Array.isArray(bundle.colors)
  ) {
    return `${where}: colors must be an object`;
  }
  const colors = bundle.colors as Record<string, unknown>;
  const entries = Object.entries(colors);
  if (entries.length < MIN_THEME_COLORS || entries.length > MAX_THEME_COLORS) {
    return `${where}: colors must hold ${MIN_THEME_COLORS}..${MAX_THEME_COLORS} entries`;
  }
  for (const [token, value] of entries) {
    if (RETIRED_THEME_COLOR_TOKENS.has(token)) continue;
    if (!THEME_TOKEN_SET.has(token)) {
      return `${where}: "${token}" is not a theme colour token (see theme.css)`;
    }
    if (typeof value !== "string" || !isValidColorValue(value)) {
      return `${where}: "${token}" has an invalid colour value — only concrete hex / rgb() / rgba() / hsl() / hsla() / transparent are accepted`;
    }
  }
  // wording (T-16a1 P3) is an optional per-language text-override overlay.
  if (validateWordingFn === null) {
    // The paint path (lib/themePaint.ts) has no wording sink at all, so the
    // wording grammar — and the 25 kB message-key whitelist behind it — is not
    // in its import graph. A record that carries `wording` anyway is NOT
    // silently accepted: it is rejected, so "this path never sees wording" is
    // an ENFORCED invariant rather than an assumption.
    if ((bundle as { wording?: unknown }).wording !== undefined) {
      return `${where}: wording is not accepted on this path`;
    }
  } else {
    const wErr = validateWordingFn(
      (bundle as { wording?: unknown }).wording,
      where,
      skipped
    );
    if (wErr) return wErr;
  }
  // fonts (T-16a1 P4) is an optional --font-* → safe-family overlay.
  const fErr = validateFonts((bundle as { fonts?: unknown }).fonts, where);
  if (fErr) return fErr;
  // avatars (T-16a1 P5; T-ea81) is an optional per-role embedded-image overlay.
  const aErr = validateAvatars((bundle as { avatars?: unknown }).avatars, where);
  if (aErr) return aErr;
  const asErr = validateAvatarStates(
    (bundle as { avatarStates?: unknown }).avatarStates,
    where
  );
  if (asErr) return asErr;
  // navIcons (T-ea81) is an optional per-nav-tab embedded-image overlay.
  const nErr = validateNavIcons((bundle as { navIcons?: unknown }).navIcons, where);
  if (nErr) return nErr;
  // backgrounds (T-081b) is an optional outer-canvas image overlay.
  const bgErr = validateBackgrounds(
    (bundle as { backgrounds?: unknown }).backgrounds,
    where
  );
  if (bgErr) return bgErr;
  // backgroundModes (T-081b) says HOW each of those images is laid down.
  return validateBackgroundModes(
    (bundle as { backgroundModes?: unknown }).backgroundModes,
    (bundle as { backgrounds?: unknown }).backgrounds,
    where
  );
}

/** Validate the whole custom_themes array (shape + token whitelist + colour
 * grammar + unique ids). Returns an error message, or null when admissible. */
export function validateThemeBundlesWith(
  bundles: unknown,
  validateOne: (b: unknown, where: string) => string | null
): string | null {
  if (!Array.isArray(bundles)) {
    return "custom_themes must be an array";
  }
  if (bundles.length > MAX_CUSTOM_THEMES) {
    return `custom_themes must hold at most ${MAX_CUSTOM_THEMES} themes`;
  }
  const seen = new Set<string>();
  for (let i = 0; i < bundles.length; i++) {
    const err = validateOne(bundles[i], `custom_themes[${i}]`);
    if (err) return err;
    const id = (bundles[i] as ThemeBundle).id;
    if (seen.has(id)) return `custom_themes[${i}]: duplicate id "${id}"`;
    seen.add(id);
  }
  return null;
}

/** Whether a display.theme value is admissible given the custom id set:
 * "" (unset) | a built-in | an existing custom id. */
export function isValidDisplayTheme(theme: string, customIds: Set<string>): boolean {
  return (
    theme === "" ||
    isBuiltinTheme(theme) ||
    isBundledBuiltinTheme(theme) ||
    customIds.has(theme)
  );
}
