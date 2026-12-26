# Per-member custom avatar

Status: implemented design
Decision date: 2026-07-27
Owner gate: only the owner may upload, replace, or remove a member avatar.

## Product behavior

Every staff member and live outsource worker may have one personal default
image bound to its stable member id, plus one image for each activity state
`idle`, `waiting` and `busy`. Only the office chat area follows the state: the
staff roster, the outsource list, the chat header and the member / outsource
detail panels. Monitor, task cards, reply cards (the Replies page and those in
task steps), lore and the collection always draw the default image, i.e. the
chain below with no state. The state is the member's activity state while its
presence is `online`; any other presence, or no reported activity, is no state:

1. personal image for the state;
2. personal default image;
3. the theme's role image for the state (`avatarStates`);
4. the theme's role image (`avatars`);
5. the role's built-in picture — only the assistant has one, the octopus logo
   on a solid deep sea-blue background, `#12557c`, the same in every theme
   (`frontend/src/assets/assistant-avatar.svg`, generated from
   `frontend/public/logo.svg` by `npm run gen:assistant-avatar`, which also
   writes it as a PNG into the bundled desk themes);
6. the built-in glyph.

An image load failure continues down the same chain. Avatar images never draw a
presence dot; `PresenceBadge` / `LifecycleDot` remain the only presence signal.
Each office chat-area point draws the row a live roster hook already holds
(`useMembers` / `useOutsourceWorkers`, both the shared roster, or the per-id read
for a released worker), through `memberAvatar()` in
`frontend/src/lib/avatarKind.ts`, so the picture follows the state without a
reload. Every other point draws the default image: Monitor, task cards, Lore
and the collection through `memberDefaultAvatar()` from the same file, while
the Replies page (`renderAsker` in `RepliesPage.tsx`) and the reply card in a
task step (`TaskReplyCard.tsx`) are the two exceptions that do not call it:
they compute the kind themselves and take only `avatarUrl` (an outsource asker
reads the per-id worker URL), so they never pass a state either. The member
detail panel is also reachable from Monitor and keeps following the state
there, since it is one component. `GET /api/members?fields=light` (no console
page asks for it) leaves `avatar_state_urls` out. The device's Animation setting
also covers avatars: when it asks for stills, an animated image shows its first
frame (a failed conversion keeps the animation). The editor is not shown on
the detail panel itself: clicking the identity card's avatar (staff and
outsource detail panel alike, one shared `AvatarSettingsButton` wrapping the
avatar) opens it in a dialog titled Avatar: four slots (Default, Idle,
Waiting, Working), four columns on a computer and two at phone width. Only
the owner's avatar is clickable; without the upload handlers it is a plain
picture.

## Contract and authorization

- `PUT /api/members/{member_id}/avatar` accepts a raw image body. Optional
  `filename` and `mime` query parameters preserve source metadata.
- Both routes take an optional `state` query (`idle` / `waiting` / `busy`);
  without it they act on the default image, any other value is `422`.
- `DELETE /api/members/{member_id}/avatar` is idempotent.
- Both routes require the owner principal and are excluded from MCP exposure.
- `MemberDTO.avatar_url` is optional for both staff and outsource members, so
  old records and clients preserve the existing fallback behavior.
  `MemberDTO.avatar_state_urls` carries the state images and is omitted when
  the member has none.
- Uploads accept PNG, JPEG, WebP or GIF up to 256 KiB; animated images are
  stored as uploaded. The server checks magic bytes
  and rejects an SVG, arbitrary data, or a declared MIME mismatch with `422`;
  an oversized body receives `413`.
- A successful mutation returns a narrow `MemberAvatarDTO`.

The editor (the member dialog and the owner's single slot alike) refuses an
unsupported type in the browser, and shrinks a PNG, JPEG or WebP pick over
the cap before uploading it (`frontend/src/lib/avatarFit.ts`): it decodes the
image with its EXIF orientation applied, crops the centered square, scales it
down to at most 512 px a side, and re-encodes it (JPEG stays JPEG, PNG and
WebP become WebP so transparency survives, or PNG where the browser cannot
encode WebP), lowering quality and then size until the result fits. The
uploaded `filename` and `mime` follow the bytes produced. A pick already
within the cap is uploaded untouched. A GIF over the cap is refused instead,
since re-encoding would freeze its animation; a pick over 25 MiB or 50
megapixels (checked before its pixels are decoded, so a huge panorama cannot
exhaust a phone's memory), or one that cannot be decoded or made to fit, is
refused with the same too-large message.

The browser-side checks exist for fast feedback, but server validation is the
security boundary. Route authorization, rather than a hidden UI control, is the
permission boundary.

## Persistence and lifecycle

`member.avatar_attachment_id` is the default image's single ownership pointer;
each state image's is its `member_avatar_state` row (`member_id`, `state`,
`attachment_id`, migration 00132). Image bytes
reuse the attachment store (`attachment_store.go`), with a dedicated fresh `ava-...` id on every upload.
The new id also cache-busts browsers after replacement.

Replacement is one database transaction: insert the new blob, point the member
(or the state row) at it, delete the previous blob, then commit. Removal clears the pointer and
deletes the owned blob in one transaction. Hard member deletion and migration
rollback also remove the owned blob so no orphan remains. Display names are
never storage keys. The `ava-` namespace is single-owner: chat/reply/task
attachment refs and task artifacts reject it, because those records may outlive
an avatar replacement. General member upserts also leave the avatar pointer
untouched; only the dedicated avatar mutators may replace or clear it, so a
stale lifecycle snapshot cannot erase a newer avatar.

The route publishes `member` SSE after either staff or outsource mutation.
Existing consumers refetch their lightweight DTOs; image bytes never enter SSE.

## Compatibility, rollback, and verification

The migration adds a non-null column with an empty default, making existing
rows resolve to the old theme/glyph fallback without a backfill or deployment
ordering constraint. Rollback deletes only blobs referenced by the avatar
column before dropping it; rolling back 00132 deletes the state images' blobs
and drops their table, leaving default avatars untouched.

Regression coverage pins upload, persistence, replacement cache busting, old
blob cleanup, idempotent removal, validation failures,
unsupported member kinds, owner-only/MCP-excluded routing, DTO compatibility,
frontend fallback behavior, and editor feedback. Generated OpenAPI clients are
regenerated from `spec/openapi.json`; generated files are not hand edited.

## The owner's own avatar

The owner is not a member row, so his personal image has its own pair of
routes and its own pointer, with the member routes' formats, cap and errors:

- `PUT /api/owner/avatar` (raw body, optional `filename` / `mime` query, no
  `state`: one image only, replace semantics) answers `OwnerAvatarDTO`;
  `DELETE /api/owner/avatar` is idempotent. Both are owner-only (admin agents
  are refused too) and excluded from MCP.
- Read side: `SettingsDTO.owner_avatar_url` on `GET /api/settings`, beside
  `owner_name`; `PATCH /api/settings` cannot set it. Either route that changed
  something emits the `settings` SSE topic, which the cockpit's
  `useOwnerAvatar` answers by rereading settings, so other tabs and devices
  follow without a reload.
- Storage: the `setting` row `owner.avatar_attachment_id` holds an `ava-` blob
  id in the attachment store (no migration). Replace and remove are one
  transaction each, deleting the previous blob, and `collectSurvivingBlobRefs`
  lists the setting row so no sweep collects a live owner avatar.
- Display order, wherever the owner is pictured (the account button at the top
  right, the account menu's header, his creator chip in the collection): his
  personal image, the theme's `avatars.owner`, then the fallback (the account
  button's circle-user line icon, the person glyph elsewhere).
- The account menu's header avatar is the member detail panel's avatar
  button (`avatar-settings__open`, 「設定頭像」): clicking it closes the menu
  and opens the same 「頭像」 dialog (`AvatarSettingsDialog`) with only the
  default slot, whose upload / replace / remove, refusals, busy and error
  states are the member editor's. Closing the dialog returns focus to the
  account button, since the menu that held the avatar is gone.
