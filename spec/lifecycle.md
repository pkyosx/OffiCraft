# spec/lifecycle.md — identity, boot, and reconcile lifecycle contract (M1 wire freeze)

> Status: **frozen** (M1 spec freeze). Behavioural contract for the lifecycle surfaces that
> `spec/openapi.json` cannot express: the JWT claim envelope and secret resolution, the boot
> context assembly, token TTL semantics, and the server-reconcile producer's decision
> surface (the START/STOP/UNINSTALL state machine and its timers). A replacement
> implementation MUST satisfy every MUST/MUST NOT here.
>
> Source of truth at freeze time: commit `6dd7280`; docs/design/state-model.md is the
> owner-approved logical spec.

## 1. JWT — the one identity token (REST / MCP / SSE)

### 1.1 Format and claims

- Compact JWS: three base64url segments `header.payload.signature`, HMAC-SHA256 over
  `header.payload` keyed by the symmetric secret. Header MUST be
  `{"alg":"HS256","typ":"JWT"}`.
- Claim envelope:

```json
{"sub":"m-1a2b3c","scope":"agent","iat":1752192000,"exp":1752278400,"machine_id":"m-9f8e7d"}
```

  - `sub` — the identity id (the owner id, or a member id); the write-attribution key.
    MUST be non-empty (mint refuses an empty sub; verify rejects a missing sub).
  - `scope` — capability scope, closed vocabulary `"owner" | "agent"`.
  - `iat` / `exp` — integer unix seconds; `exp = iat + ttl`.
  - `machine_id` — OPTIONAL placement claim ("token = who + where"): the machine the agent
    was minted onto. Omitted entirely when empty. Owner tokens and warden
    tokens carry no `machine_id`. The SSE listener projects observed position from this
    claim (spec/sse.md §5).
  - `channel_key_id` — OPTIONAL, owner tokens only: the channel key of the console-page
    browser the token was given to. The token is valid only while that key is active
    (§1.3 cut 6). Omitted for every other owner token.
- Verification MUST, in order: check the 3-segment shape; reject any header `alg` other
  than `HS256` (no `alg:none` downgrade); compare the signature **constant-time** against
  each key in the signing-key ring (§1.2) until one matches; require a
  numeric `exp` and reject `now >= exp` (expired) WHEN one is present — a MISSING `exp` is
  accepted and means "does not expire", which is the backwards-compatibility rule for the
  warden credentials minted before §1.6 and MUST NOT be tightened while any are in the
  field; require a non-empty `sub`. Failures MUST map to 401 at the HTTP gate.
  An expired token is expired under every key, so verification MUST stop at the first
  `exp` failure rather than pay an HMAC per key to reach the same answer. The refusal
  MUST NOT say WHICH key failed, or how many were tried.

### 1.2 Signing keys — DB settings authority, one ring, one signer

The signing keys live in the DB settings store as a RING: `auth.jwt_keys` (a JSON array of
`{id, key, created_ts}`, the key being base64url of the raw bytes) plus
`auth.jwt_active_key_id`, which names the ONE key that signs. Every key in the ring
VERIFIES; only the active one MINTS. The ring is decoupled from the owner password: a
password change never rotates it, so already-issued tokens keep verifying.

The ring is loaded at app assembly and thereafter held BY POINTER, shared by the minting
surfaces and by the HTTP gate. Rotation therefore takes effect on the next request —
there is no restart and no handler rebuild. (This is a reload within ONE process: the DB
row is the durable authority. Another process on the same database — the host CLI below,
or a second server — is followed only through the signing mark: a running server compares
the stored `auth.jwt_active_key_id` with its own at every enforce-mode recheck (a few
seconds, whether enforce mode is on or off) and reloads the whole ring when they differ.
A change that leaves the signing mark where it was, such as removing a retired key, is
not seen until restart.)

Two operator actions, and no timer anywhere:

- **rotate** mints a key, appends it and moves the signing mark. Every existing key stays,
  so nothing already issued stops working. The outgoing key never signs again.
- **remove** drops a retired key, and refuses to touch the one that is signing. THIS is
  the revocation: every token — and every `?sig=` share credential, both the attachment
  share-link one and the comparison one (`GET /api/diff`), which OpenAPI documents as
  "derived from the server signing secret" and which are therefore governed by this ring
  too — produced under that key stops verifying the instant the call returns,
  with no grace period. It is a human's decision precisely because it has no undo.
  ⚠️ Warden credentials expire again since §1.6, but "wait for the old tokens to expire" is
  still the SLOW strategy rather than the answer: a machine's credential lives up to the
  full lifetime (30 days by default) and is replaced at two thirds of it, so a key that has
  stopped signing may still have credentials in service for two thirds of a lifetime. The
  test is `token_key_current` on `GET /api/machines`, not the calendar (§1.6 condition 1).
  Credentials minted before §1.6 carry no `exp` at all and are valid until their key leaves
  the ring or that machine renews.

Turning on encrypted-channel enforce mode (`POST /api/channel/enforce` from a joined
browser, or `ocserverd channel-enforce on` on the host; spec/openapi.json) is the one other
writer of the ring, and it is not an operator key action but a side effect of the switch:

- in ONE transaction with the switch it mints a key and makes it the WHOLE ring, so every
  other key stops verifying tokens at once (§1.3 cut 4 on all of them, without the
  convergence §1.6 condition 1 asks for — machines and browsers that joined the channel
  get fresh credentials through it instead). Turning it on while it is already on writes
  nothing: the ring stays as it is, and the API answers without a token.
- the keys it drops are NOT deleted: they move to `auth.share_retained_keys` and keep
  verifying share-link `?sig=` credentials (both kinds), and the one-hour file links and
  client registrations of the MCP server for AI tools, never a token. That list only
  grows, is not on the settings page, and no operator action removes a key from it. So for
  a link signed before enforce mode was first turned on, "remove is the revocation" above
  does not hold: nothing short of editing the database stops it.

All three MUST write the DB BEFORE swapping memory, so a failed write cannot leave a
process signing with a key no restart could recover.

Key ids MUST be random and persisted, NEVER derived from key material. A hash-derived id
is harmless for a random key and a password oracle for a migrated one, whose key is
`SHA-256` over the owner password (provisioning step 2 below).

Provisioning, first match wins:

0. an existing `auth.jwt_keys` ring (the steady state once this install has one);
1. an existing DB `auth.jwt_secret` value — the pre-ring row, adopted VERBATIM as the
   ring's first key and given a fresh random id, which is then persisted. The row is not
   deleted: it is the key every already-issued token is signed with;
2. one-shot import from a pre-settings-table install's `oc.toml`: an explicit
   `[auth].secret` (UTF-8 bytes) verbatim, else — when the file carries a password — the
   password-DERIVED secret `SHA-256(b"officraft.jwt.hs256.v1:" + password_utf8)`
   (this derivation string stays contract for the migration: every token such an install
   had already issued is signed with that derived key, so importing it means zero
   token invalidation);
3. a fresh 32-byte random mint (a truly new install).

HS256 + a shared secret means tokens minted by one implementation verify in another. The
retired `var/jwt_secret` fallback file has no successor.

### 1.3 Mint surfaces and TTL semantics

| mint | scope / sub | ttl | machine_id claim |
|---|---|---|---|
| `POST /api/login` (owner password **+ TOTP code once enrolled** → token) | `owner` / the fixed single-tenant owner id `"owner"` | DB setting `auth.owner_token_ttl` (default **86400 s**; owner-adjustable via `PATCH /api/settings`, applies from the next login) | none |
| `POST /api/auth/passkey-login/finish` (public; a registered owner passkey's assertion → token, no password, no TOTP) | `owner` / `"owner"` | `auth.owner_token_ttl`, the same as `/api/login` | none |
| `POST /api/channel/join/finish` (public, only while enforce mode is on; the password join: OPAQUE proves the owner password, plus the TOTP code once enrolled → token sealed to the joining browser) | `owner` / `"owner"` | `auth.owner_token_ttl`, the same as `/api/login` | none |
| `POST /api/channel/join/passkey/finish` (public, only inside a join connection of the encrypted channel and only while enforce mode is on; the passkey join: a registered owner passkey's assertion over a challenge bound to the handshake's browser key and the server key → token to the joining browser inside that TLS connection, no password, no TOTP) | `owner` / `"owner"` | `auth.owner_token_ttl`, the same as `/api/login` | none |
| `POST /api/channel/enforce` (owner, through the encrypted channel; only when this call turned it on) and `POST /api/channel/browser-key` when it turns enforce mode on by itself, which only a registration through the encrypted channel opened with the registered key does (the response's `token`; a direct registration never carries one) — a fresh token for the calling session, because turning enforce mode on retires every earlier signing key | `owner` / `"owner"` | `auth.owner_token_ttl`, the same as `/api/login` | none |
| `POST /api/mint` (owner-gated) | `agent` / `body.member_id` | `min(ttl_days*86400, 400 days)` — the 400-day ceiling MUST cap every long-lived agent token, and an `exp` is ALWAYS stamped (`mintJWT` computes `now + ttl` unconditionally; `ttl_days: 0` mints a token that is already expired, never a permanent one). 🔴 For a member whose `kind` is NOT `warden`, the ceiling is not a guarantee of lifetime: the token carries NO exemption from the §1.2 cut 3 agent floor, so it dies the moment that member next reports waking, however many days are left on it (owner 2026-08-30, rc-162a4ace086d option 0 — asked and accepted). A long-lived token handed to an external script therefore stops working at that member's next boot. 🔴 THE `kind="warden"` CASE IS THE EXCEPTION AND IT IS OPEN ON PURPOSE. This route resolves its target with `staffOnly`, which refuses `kind='outsource'` and NOTHING ELSE — so a mint MAY be aimed at a machine (warden) member, and §1.2 cut 3 exempts `kind="warden"` rows by design. The resulting token is therefore an `agent`-scope credential that NO boot report can end. It is NOT unrevocable: it still expires (≤ 400 days), and removing that machine from the roster still refuses it through the cut 2 machine revocation. What is missing is only the boot cut. Two guards were proposed for this — refusing a machine target here, and raising the floor at dispatch time — and owner DEFERRED both on 2026-08-31, verbatim 「都先不加」(rc-b08b0a5d678b, free text, no option selected). That is a POSTPONEMENT, not an accepted permanent gap: this paragraph MUST be revisited rather than read as a settled design. | none |
| `POST /api/bootstrap` (with `member_id`) | `agent` / member id | DB setting `auth.agent_token_ttl` (default **604800 s**) | `member.desired_machine_id` (omitted if empty) |
| reconcile START payload (server-side, per spawn) | `agent` / member id | `auth.agent_token_ttl` | `member.desired_machine_id` |
| machine onboard / boot-command exec-token; bootstrap-here only while the encrypted channel's identity key is not loaded | `agent` / warden member id | DB setting `auth.warden_credential_lifetime_secs` (default **2592000 s** = 30 days; §1.6) — `exp = iat + lifetime`, response `expires_in` = the same number | none (warden tokens carry no placement claim) |
| `POST /api/machines/claim` (public; redeems a one-time claim code) | `agent` / warden member id | `auth.warden_credential_lifetime_secs` — the same mint used by every warden install path | none (warden tokens carry no placement claim) |
| `POST /api/machines/channel-join` (only inside a join connection of the encrypted channel; redeems a one-time join code from the install command, or the one bootstrap-here mints when the identity key is loaded) | `agent` / warden member id | `auth.warden_credential_lifetime_secs` — the same warden mint | none (warden tokens carry no placement claim) |
| `POST /api/channel/machine-credential` (only through the encrypted channel; the caller is the machine whose active key the handshake proved) | `agent` / that warden member id | `auth.warden_credential_lifetime_secs` — the same warden mint | none (warden tokens carry no placement claim) |
| `POST /api/channel/member-credential` (only through the encrypted channel, for a member that runs on the calling machine: wanted online, or being stopped gracefully and not reported stopped since that stop was asked for, because that report needs a credential that verifies) | `agent` / `body.member_id` | `auth.agent_token_ttl` | the calling machine |
| `POST /api/machines/renew-credential` (a warden replacing its OWN credential — §1.4) | `agent` / the caller's own warden member id | `auth.warden_credential_lifetime_secs` — the SAME mint as the install paths above, deliberately not a second one | none (warden tokens carry no placement claim) |

Warden credentials are revoked three ways: they now EXPIRE (§1.6); removing that machine
from the roster rejects its next gated request; and removing the KEY that signed it
(§1.3 cut 4) rejects every credential that key signed at once. The second is per machine
and is the ordinary one; the third is the fleet-wide one and requires convergence first
(§1.3).

⚠️ **Warden credentials minted before the §1.6 change carry no `exp` and MUST go on being
accepted.** Verification MUST treat a missing `exp` as "does not expire" (§1.1), because
every machine installed before that change is holding one and its only route to a finite
credential is the §1.4 renewal it performs itself. An implementation MUST NOT refuse a
credential for lacking an `exp`, and MUST NOT derive a renewal deadline from `exp` — see
§1.5, which requires the trigger to read `iat`.

The 400-day cap remains the ceiling for non-warden agent-token mints, and it is also the
ceiling of the warden lifetime setting (§1.6).

- Login MUST verify the password against the DB-stored argon2id hash (`auth.password_hash`)
  and answer a flat 401 for a wrong password OR no set password, with no distinguishing
  hint (the first-run state is disclosed only by the PUBLIC `GET /api/auth/status`).
- **Second factor (TOTP).** While `auth.totp_secret` holds an ACTIVE secret, a correct
  password is NOT sufficient: login MUST also verify a RFC 6238 code (HMAC-SHA1, 6 digits,
  30 s step, ±1 step accepted) and MUST answer the SAME flat 401 when the code is missing
  or wrong — the refusal never says which factor failed, because naming it confirms a
  correct password to someone who guessed only that half. Codes are SINGLE-USE: the
  highest step accepted is persisted as `auth.totp_last_step` and every candidate at or
  below it is refused, so a code cannot be replayed inside its own acceptance window.
  Verifying and advancing that floor MUST be one critical section, or two concurrent
  logins presenting the same code both pass.
  - **Rollout flag.** `auth.mfa_offered` (default **false**, so an install that
    upgrades into this build is unaffected until its owner opts in) decides
    whether the factor may be SET UP: while it is false `…/enroll` and
    `…/activate` MUST answer 403 and the cockpit hides the entry. It is read and
    written by the owner-gated `GET /api/auth/mfa` / `POST /api/auth/mfa/offer`,
    deliberately NOT by `GET /api/settings` (admin_agent floor + MCP tool — the
    owner's credential posture is not an agent read path).
    🔴 It MUST NOT gate verification. While a factor is armed, withdrawing the
    feature leaves login demanding the code, `mfa_required` true, and `…/disable`
    working. A flag that switched verification off would be a bypass: a stolen
    owner token could withdraw the feature and walk past the factor that exists
    to stop exactly that.
  - Arming is a two-step ceremony and BOTH steps are owner-gated: `POST /api/auth/mfa/enroll`
    writes an inert `auth.totp_pending_secret` and returns it once (the only moment a secret
    crosses the wire); `POST /api/auth/mfa/activate` MUST require the current **password**
    as well as a code from that pending secret before promoting it. The password is required
    because ARMING is as destructive as removing — a stolen owner token alone could
    otherwise install a factor the attacker controls and lock the owner out.
  - `POST /api/auth/mfa/disable` MUST require both the password and a live code: a factor a
    stolen session can switch off protects nothing after the theft. It is therefore NOT the
    lost-authenticator path — that is the local `ocserverd mfa-disable` command, which
    substitutes proof of host shell access and takes effect at the next serve start.
  - `GET /api/auth/status` additionally discloses `mfa_required` to unauthenticated callers,
    deliberately: the login wall must render the right fields before any token exists, and a
    distinguishable "password ok, code missing" refusal would leak strictly more.
- **One-time login link.** `POST /api/auth/login-link` exchanges a code minted on the station
  host by `ocserverd login-link` for the same owner token as login. It is off until the host
  runs `ocserverd login-link enable` (`auth.login_link_enabled`; not in `/api/settings`).
  Only a sha256 of the latest code is stored (`auth.login_link`), it expires 600 s after
  minting, and a success deletes it in the same transaction. Every refusal cause, an
  unreadable stored row included, is the same flat 401. It does NOT ask for the TOTP
  code: minting needs host shell access, which can already run `ocserverd mfa-disable`.
  Both rows are read per request, so a running serve
  follows the CLI without a restart.
- **Passkey sign-in (WebAuthn).** `POST /api/auth/passkey-login/begin` → the browser's
  `navigator.credentials.get` → `POST /api/auth/passkey-login/finish` mints the same owner
  token as login and does NOT ask for the TOTP code: registration and sign-in both demand
  `userVerification: required`, so possession of the device plus its biometric/PIN is
  already two factors. Owner only; no agent, member or warden passkeys.
  - The RP ID is the request `Host` without port and is fixed per ceremony: a passkey signs
    in only to the host it was registered on. Through a channel connection the console page
    (`POST /api/channel/console-page`) opened, the assertion MUST be signed at that page's
    origin instead of this host's, and only while the page is on: off, `…/begin` is a 403
    and `…/finish` the flat 401. An IP host (e.g. `127.0.0.1`) can never be an
    RP ID, so both begins answer 400 there and `GET /api/auth/status` reports
    `passkey_login_available: false`; that field is a fact about the HOST and MUST NOT
    disclose whether any passkey is registered (`allowCredentials` is always empty).
    Every port on `localhost` shares the RP ID `localhost`, so a `localhost` Host is
    accepted only on the port this server listens on; another port gets the same 400 and
    `false`, and its `…/finish` is refused.
  - Every `…/finish` refusal — unknown/expired/used ceremony, other host or port, a user
    handle that is not the owner's, bad signature,
    sign counter gone backwards (the row is stamped `clone_warning_ts`, which the list shows
    until the passkey is deleted),
    deleted passkey — MUST be the same flat 401 served after the refusal floor, and the
    route shares `/api/login`'s throttle (concurrency cap → 429 + `Retry-After`).
    `…/begin` does not take a throttle slot: it verifies nothing.
  - 🔴 A `…/finish` refusal MUST NOT raise the password-exposure alert below: a failed
    passkey says nothing about the password, and an anonymous caller could fire the alert
    at will.
  - Registration (`POST /api/auth/passkeys/register/begin`, owner-gated) MUST re-verify the
    current password, like `…/mfa/activate`; a passkey outlives the session that planted it.
  - Credentials are read per request, so a delete (`DELETE /api/auth/passkeys/{id}`) and the
    lost-device CLI `ocserverd passkey-reset` take effect at the next sign-in with no
    restart. Neither revokes owner tokens already minted with the passkey; those live to
    their TTL or the next password change.
- **Credential-attempt brake.** It applies to the PUBLIC seams whose success hands the
  caller an owner token, and to NOTHING else: `POST /api/login`,
  `POST /api/auth/activate`'s claim token, `POST /api/auth/login-link` and
  `POST /api/auth/passkey-login/finish`.
  `POST /api/auth/change-password`, the `/api/auth/mfa/activate` +
  `/api/auth/mfa/disable`, `/api/auth/passkeys/register/begin` and `/api/channel/enforce` credential checks are NOT braked in any way — no floor, no
  concurrency cap, no call into the throttle at all.

  🔑 **The dividing line is whether an UNAUTHENTICATED caller can reach the seam and
  leave it holding an owner token, not whether the seam is a login.** Those are different
  sentences and activate is where they come apart: it is not a login, yet it is braked,
  because it is public, its success logs the caller in as the owner, and it runs the same
  argon2id as login. A future seam that is public and ends in an owner token belongs
  behind this brake regardless of what it is called.

  The public MACHINE seams that check a signature or a long random value are outside it:
  `POST /api/machines/claim`'s claim code, the encrypted channel's handshake
  (`GET /api/channel`, where the TLS session proves the registered client key) and the
  channel's machine join (`POST /api/machines/channel-join`'s join code). Those secrets
  cannot be guessed, so a brake buys nothing there; and the brake is a few slots shared
  by the whole station, so putting them behind it would let unverified connections hold
  the slots the owner's login needs.

  The password join (`POST /api/channel/join/start` + `…/finish`, answered only while
  enforce mode is on) is the other kind: it verifies the owner password (through OPAQUE)
  and the second factor, and a password can be guessed, so it is braked. Its success is an
  active browser key and an owner token. It checks the password and the second factor
  before minting either, but unlike a login it lets the browser learn whether the password
  is right without sending `…/finish` (the browser cannot open the server's answer to
  `…/start` otherwise). Every `…/start` that answers a `join_id` is therefore counted in
  server memory as an unfinished join when it answers; a `…/finish` for that `join_id`
  whose KE3 proves the password takes it back (a wrong second factor after that raises
  the sign-in alert instead), and an unknown, expired or reused `join_id` takes nothing
  back. When the joins not yet reported reach 5 within 15 minutes or 20 within 24 hours,
  the assistant gets one system chat message naming which was reached, the count, and the
  minutes (UTC) at which the first and the last of the joins it counts were started; at
  most one goes out every 15 minutes, and joins counted meanwhile are added to the next
  one. If the joins not yet reported reach either threshold before the 15 minutes are up,
  they are judged again when the 15 minutes are up, with or without a later join, on
  those still unfinished then: the message goes out if they reach either threshold in a
  window ending at any minute of those 15 minutes or at that moment, and names the count
  in the earliest such window. Joins completed since no longer count, and later joins do
  not push earlier ones out of the judgment. If they reach neither, nothing goes out
  then, and it goes out with the first unfinished join that brings them to either
  threshold. Guessing slower
  than both is never reported. The count is one counter per minute over 24 hours, in
  memory, reset by a restart. It has a pool of its own: the same two mechanisms and the same refusal floor as below, with fewer
  slots than the login pool, so guessing through the join stays slower than through
  `/api/login` and junk join traffic cannot make the owner's login answer 429. What waits for the floor is what comes after the
  slot is taken, and the two routes take it at different points:
  - `…/start` answers at once everything it refuses before taking a slot: a malformed
    body or `ke1` (422), enforce mode off (409), no channel (503), a request from the
    console page while that page is off (403), no password-join record
    yet (409). From the slot on, every answer is held to
    the floor, the success included — a wrong password is discovered only by the browser,
    which then never sends `…/finish`, so the attempt itself is what must cost — and so
    are a `ke1` the OPAQUE step rejects (422) and a full session table (429).
  - `…/finish` takes its slot before anything but a malformed body (422), enforce mode off
    (409) or no channel (503). Its 401 refusals — unknown or expired join, wrong `ke3`, a payload that does not
    open, a wrong second factor — are held to the floor. A key that cannot be a browser
    key (422), a key revoked earlier or registered to a machine (409), a
    join from the console page after that page was turned off (409), a
    join sent through the channel by a browser key revoked meanwhile (403), and
    the success answer at once.

  The passkey join (`POST /api/channel/join/passkey/start` + `…/finish`, reachable only
  inside a join connection of the encrypted channel and answered only while enforce mode
  is on) also ends in an active browser key and an owner token. Its `…/start` does no
  credential work and takes no slot, as `/api/auth/passkey-login/begin`. Its `…/finish`
  takes a slot in the password join's pool before anything but a malformed body (422),
  a request outside a join connection (409), enforce mode off (409) or no channel (503).
  From the console page both work only while that page is on: off, `…/start` is refused at
  once (403) and `…/finish` with the 401. A key that joins from there MUST be revoked with
  the page's other keys. Every 401 refusal is held to the floor, and a key revoked earlier or registered to a
  machine (409) and the success answer at once. A passkey cannot be guessed, so nothing
  about it is counted as an unfinished join, and a refusal never raises the sign-in alert.

  The brake keeps NO failure history: there is no attempt counter, no exponential backoff,
  no lockout and no decay window (the unfinished-join count above only notifies; it never
  slows or refuses anyone). Each pool is the same two mechanisms:
  - a **concurrency cap** on credential verifications in progress at once, shared by the
    seams of that pool. A caller refused for concurrency gets **429 + `Retry-After`**; on
    the owner-token seams that is the only 429 they can produce (the join's `…/start` has
    the second one above). It exists for memory as much as for policy: argon2id is
    ~19 MiB a verification, so an unbounded burst is an OOM kill.
  - a **refusal floor**: a refusal answers no earlier than a fixed interval after the
    request started, while a SUCCESS is answered immediately (`…/start` above is the one
    exception). Together with the cap this bounds the front door at `cap ÷ floor` attempts
    a second.

  Because every braked seam is public, nothing an AUTHENTICATED caller does can consume a
  slot the login page needs. That coupling existed while the owner-gated seams shared the
  pool — a token holder could fill it and make the owner's own login answer 429 — and
  removing them from the brake removed it. ⚠️ The accepted consequence is that a holder of
  an owner token may guess the current password at change-password without a brake; the
  reasoning is that a stolen owner token is already the disaster this design defends against
  rather than one a delay mitigates.

  🔑 **"Without a brake" is not "unbounded", and the difference is measured rather than
  asserted.** change-password holds the settings writer lock (`settingsWriteMu`) across its
  password verification, so those verifications are fully SERIALISED — 8 concurrent calls cost
  7.1–7.9x one call (ratio ≈ N), against login's 4 concurrent at 1.15–1.31x (ratio ≈ 1) as
  the control. A token holder therefore gets roughly one guess per verification, and the
  process-wide ceiling on concurrent password hashing is the brake's cap plus that one.
  Removing the brake from this route changed neither figure — the lock was always the
  binding constraint — only the depth of the queue behind the lock.

  ⚠️ That settings writer lock is SHARED with `/api/login`'s second-factor step, so sustained
  traffic on change-password queues every login's code check behind it. It is not the lock
  settings readers take: reading settings (the auth gate included) never waits on it. This predates the
  brake changes and is recorded here because it was previously written down nowhere.

  There is deliberately **no lockout of any kind**, and that is the point of the shape: the
  earlier counter refused callers BEFORE verifying them, so a stranger reaching the login
  page could hold the owner out with a trickle of failures and only a host shell could lift
  it. Nothing here has state an attacker can drive.

  Three rules are contract, not style:
  - the brake MUST sit AFTER any refusal that consults no credential (the `409`s on
    /api/auth/activate, mfa/activate and mfa/disable), or a documented 409 becomes a 429;
  - the gate MUST reserve, not merely read: a concurrent burst that only inspects state
    passes in its entirety, which both defeats the floor and admits N simultaneous
    argon2id verifications;
  - the floor MUST be a DEADLINE measured from the start of the request, never a sleep
    added after the decision, and it must be served with no other lock held. Every
    `/api/login` refusal — wrong password, wrong code, or both — MUST be indistinguishable
    by message AND by elapsed time, or the identical refusal message discloses through
    latency exactly what it refuses to say.
- **Password-exposure alert.** The one `/api/login` refusal that carries information is a
  CORRECT password with a wrong second factor: the password has leaked, and no brake
  repairs that. The server therefore posts a durable chat message to the seeded assistant
  asking her to have the owner change it. It MUST be dispatched asynchronously (doing the
  work inline makes that one branch measurably slower than the others and leaks the bit the
  floor is hiding) and MUST be rate-limited to at most one message per window, carrying the
  number of attempts folded into it (the trigger is attacker-controlled). It is a mailbox
  message, not a wake: an offline assistant reads it when she next comes online.
- First-run claim: while no password is set, serve start mints a one-shot
  `auth.claim_token` and prints it ONLY to the local serve log / installer banner;
  `POST /api/auth/activate` MUST require it (401 mismatch, served no earlier than the
  refusal floor; 409 once a password exists; 429 when the concurrency cap is full) and MUST
  consume it on success. The same request carries the station's display language
  (required, `zh` or `en`), stored in the transaction that stores the password. Possession proves host shell access — the gate
  against a public-tunnel visitor claiming a fresh server. On a release build (a stamped
  version, not a self-build's "0.0.0") the same transaction stores
  `updater.auto_update = true` and `release_announce.floor` = its own version, so a new
  install starts with auto-update on and is never told about older releases; a self-build
  stays off, since the updater would replace it with the official release.
- Machine claim codes: the onboard / boot-command responses mint a **one-time claim code**
  (32 random bytes, base64url) alongside the exec-token, and the `boot_command` one-liner
  carries the CODE (`install.sh?code=`), never the token. The code lives **600 s**, is
  **single-use** (consumed atomically by a successful `POST /api/machines/claim`), and is
  held in memory only — a server restart voids it, which MUST read exactly like expiry.
  Every failed redemption (unknown / expired / already used) is the same flat 401 with no
  distinguishing hint. The legacy `install.sh?token=` surface stays byte-identical
  indefinitely.
- Token verification is stateless with these revocation cuts (cut 4 arrived with the
  signing-key ring, §1.2 — and note that unlike the others it is not a per-token cut:
  removing a key refuses every token that key signed, at once):
  1. **owner scope — the password floor.** Owner-scope tokens whose `iat` is earlier than
     the DB `auth.password_changed_at` (stamped by `POST /api/auth/change-password`) MUST
     be refused (401).
  2. **machine scope — the roster.** The machine roster is the authority over machine
     credentials (T-9cf8). Once a warden's member row is soft-deleted
     (`roster_status="removed"` — set by `DELETE /api/machines/{member_id}` and by a
     CONFIRMED `POST /api/machines/{machine_id}/teardown-here`), every gated route MUST
     refuse (401) both:
     - the machine's own token (`sub` = that warden id — a warden's token carries
       `machine_id: ""` by design, so this arm keys on `sub`), and
     - a token booted ON that machine (`machine_id` claim = that warden id), UNLESS the
       caller's own row now names a DIFFERENT `desired_machine_id` — i.e. the roster has
       already relocated it and only a stale token still points at the deleted host.

     Scope notes, all load-bearing: the cut applies to `kind="warden"` rows ONLY —
     `roster_status="removed"` is ALSO how a released outsource worker and a dismissed
     member are recorded, and those are cut 5's, with its own message. A
     failed roster read MUST NOT revoke (unknown ≠ revoked). `POST
     /api/machines/{member_id}/uninstall` KEEPS the record and therefore does NOT revoke
     anything; the machine stays on the roster and re-installable.

     **Scope of "immediate" — the cut itself is per REQUEST, not per connection.** The cut
     lives in the auth gate, which runs when a request (or an SSE handshake) ARRIVES, so on
     its own it does not tear down an SSE stream that is already open; only a RECONNECT is
     refused. `DELETE /api/machines/{member_id}` therefore ends the open connections itself,
     after its transaction commits: the SSE streams of that warden and of every member whose
     token is booted on it, and every encrypted-channel connection that machine's key has
     made a request on (closed, so a request still streaming on one ends too). In the same
     transaction it revokes the machine's channel keys, because the channel handshake
     judges the key alone, not the roster. A CONFIRMED `teardown-here` soft-deletes only
     after the daemon was torn down. Either way nothing new is enqueued for the machine:
     every new request 401s, and both `reconcile` and `wardenTargetOf` require an ACTIVE
     roster row.

     Refusal precedence on `GET /api/events`: the auth gate runs BEFORE the zombie stop
     gate, so a removed WARDEN's reconnect is a 401 (this cut). A dismissed member's or
     released worker's reconnect is the stop gate's 409 (`sseStopGateRefusal`), because
     cut 5 is deliberately not applied on that route (see cut 5).

     Because this cut turns "the server host's warden row was soft-deleted" into a
     credential revocation that also takes every agent placed on `m-server-self`,
     BOTH verbs that would soft-delete that row MUST refuse it with the same 409:
     `DELETE /api/machines/{member_id}` (pre-existing) and
     `POST /api/machines/{machine_id}/teardown-here` (added with this cut). The
     teardown refusal MUST precede the `ocwarden` subprocess — a 409 written after
     the daemon was booted out is worse than no guard.

  3. **agent scope — the member's own last 開工.** `POST /api/self/waking` MUST raise the
     reporting member's `agent_iat_floor` to the `iat` of the token THAT CALL was made
     with, and every gated route MUST then refuse (401) any `agent`-scope token whose
     `iat` is STRICTLY LESS THAN that member's floor. A member's generations overlap on
     purpose (§6.3 close-out), so the id alone cannot say which one is speaking; the
     caller's `iat` can, and this cut is what makes the NEW generation coming up end the
     previous one's authority (owner 2026-08-30, rc-fe6451abe579: 「新的一輪一上線就失效」,
     a handover cut in half being the accepted cost).

     The stamp MUST be the caller's OWN `iat` and the comparison MUST be strict. Together
     those are what stop the session that raises the floor from being refused by it,
     whatever the gap between its mint and its boot report and whatever the skew between
     the two clocks; a floor stamped from the server clock would refuse a token that
     merely took a few seconds to arrive.

     Scope notes, all load-bearing: `kind="warden"` rows are EXEMPT, and that is a safety
     property rather than an optimisation — a warden credential is `agent` scope, and a
     warden refused HERE is refused on `POST /api/machines/renew-credential` too, so the
     one path off a refused credential is shut at the same instant and the recovery is a
     hand re-install. (Before §1.6 the sentence was stronger: warden credentials carried NO
     `exp`, so such a floor could never expire out of the way and the machine was off the
     fleet permanently. It is now bounded by the credential's lifetime, which does not
     change the exemption.)
     A failed roster read MUST NOT refuse (unknown ≠ superseded), and a member that has
     never reported waking (floor 0 — every row predating the cut) refuses nothing.

     ⚠️ **NOT SOLVED, deliberately** (owner 2026-08-28: 「先不管搶同一秒的問題好了」):
     `iat` is whole seconds, so two generations of one member that start inside the SAME
     second are indistinguishable to this comparison and neither is refused. Nothing in
     this cut claims otherwise.

     🔴 **WHAT THIS CUT DOES NOT REACH.** The refusal is evaluated at REQUEST time, so an
     SSE stream that was ALREADY accepted is never re-checked against the floor. On the
     ORDINARY path that is not a narrow race but a routine gap of seconds to minutes,
     because the boot order raises the floor FIRST and connects the stream LAST:

     - Both boot sequences begin `1. report_waking` → `2. resume_summary`
       as numbered steps (`seeds/boot_sequence.md`, `seeds/boot_sequence_codex.md`).
     - NEITHER MODEL attaches its own listener. On the claude path the listener starts
       right after the boot prompt is submitted: the notification mod submits the boot
       prompt itself and then runs `ocagent listen --deliver-mod` as a child of the
       member's Claude Code, so the stream comes up alongside the boot turn rather than
       at the end of it. On the codex path
       `cli/ocwarden/codex_session.go` execs the listener only on the FIRST
       `turn/completed` — i.e. AFTER the turn in which the model has already called
       `report_waking`.
     - Step 2 is not instant: `resume_summary` can be big enough that the seed tells the
       model to spend a whole sub-agent on it rather than burn its own context.

     So the ordinary sequence is: the successor's `report_waking` raises the floor (step 1)
     → from that instant the outgoing session's ordinary calls 401, WHILE ITS SSE IS STILL
     ATTACHED and, being already accepted, never re-checked → seconds to minutes later the
     successor finally reaches step 3 and its SSE connect kicks the incumbent off
     (`Hub.Connect` is kick-old-admit-new inside ONE critical section: the `delete` and
     `close(old.kicked)` run under the same `h.mu.Lock()` as the insert). For the whole of
     that gap a live stream belongs to a credential the server has already stopped
     accepting, and the outgoing session is a mute listener: it still receives events, it
     just cannot act on any of them.

     Two further shapes, neither closed here:

     - **(a) the successor never reaches step 3.** If it stalls or dies during boot, the
       floor stays up and the incumbent keeps the SSE slot — and keeps the member
       projected `online` — until it drops on its own. Nothing else bounds this.
     - **(b) when the takeover is throttled.** The anti-flap guard (`takeoverBurst` kicks
       within `takeoverWindow`, hub.go) returns 409 BEFORE the delete/close, so a
       throttled successor does not kick anyone and the INCUMBENT keeps the slot. Its
       `report_waking` is a separate call and still raises the floor, so here too the old
       stream outlives the cut, un-re-checked, until it drops on its own — at which point
       its reconnect meets the floor and gets the `X-OC-Auth-Refusal: agent-superseded`
       marker (authz.go).

     None of this is closed by this package. Re-checking live streams against the floor
     would close all of it and is NOT proposed here.

     🔴 **TWO NAMED DEBTS, DEFERRED BY THE OWNER, NOT CLOSED** (2026-08-31, rc-b08b0a5d678b,
     verbatim 「都先不加」, free text, no option selected). Both were put to him as guards for
     the `kind="warden"` exemption above and both were declined FOR NOW; they are recorded
     here so the hole is named rather than implied by the exemption's absence:

     1. **The mint door is open.** `POST /api/mint` resolves its target with
        `staffOnly`, which refuses only `kind='outsource'` — so a mint MAY be aimed at a
        warden member, and the token it returns is `agent` scope that NO boot report can
        ever end (§1.3, mint table). Refusing a machine target at that route was proposed
        and deferred.
     2. **The floor is not raised at dispatch.** Only `report_waking` moves it, so between
        a START dispatch and the new session's own boot report the previous generation's
        token is still good. Raising the floor at dispatch time was proposed and deferred.

     Deferral is a POSTPONEMENT and not an accepted permanent design: revisit both rather
     than reading their absence as settled.

  4. **every scope — a signing key leaving the ring.** Removing a key
     (`POST /api/auth/signing-keys/{key_id}/remove`, §1.2) refuses every token that key
     signed, whatever its scope, from the next request onward. It is the ONLY cut here
     that is not per-token and not per-principal: it is per KEY, so it takes tokens
     the operator never enumerated — including `kind="warden"` credentials, which the other
     cuts deliberately exempt or cannot reach, and whose own `exp` (§1.6) is far
     enough out — up to a full lifetime — that waiting for it is not a substitute. That is why it is a human's decision with no timer and no undo, and why
     the settings page states the cost before the press. It also ends every attachment
     share-link `?sig=` produced under that key, which is not a token at all.

     Turning on enforce mode (§1.2) makes this cut on every key but the new one in a
     single step, and is the one place it is made without the convergence of §1.6
     condition 1. It differs from a removal in one way: the share links those keys signed
     survive it, and from then on no removal can reach them (§1.2).

  5. **member scope — leaving the roster.** Whenever a staff or outsource row is set
     `roster_status="removed"` — a dismissal (`DELETE /api/members/{member_id}`, or a
     custom role's delete dismissing its members) or any release of an outsource worker
     (a task close, a predecessor's release at the successor's `claim_task` or at the
     handover timeout, a displaced unclaimed successor) — from the next request onward
     every gated route MUST refuse that member's non-owner token with 401, the standard
     error envelope and the message
     `member '<id>' has left the roster; its credentials are no longer valid`. It carries
     NO `X-OC-Auth-Refusal` header.

     The one exception is the `GET /api/events` handshake, which this cut does not
     refuse: the stop gate behind it does, with its roster arm's 409 `conflict`
     (`member '<id>' is removed from the roster — SSE refused (a dismissed member must
     not re-project online)`). That is load-bearing: every `ocagent listen` version
     fail-closes and ends its own session on a run of 409s, while a 401 without the
     `agent-superseded` marker is retried forever. A session that comes back after its
     STOP was judged landed (§4.1), with an old listener binary, would otherwise keep
     running.

     Scope notes: `kind="warden"` rows are cut 2's. A failed roster read or an absent row
     MUST NOT refuse (unknown ≠ removed). A member still on the roster is unaffected
     whatever its `desired_state` — a stopped or deactivated member keeps its credentials,
     and its SSE reconnect is the stop gate's ordinary stop arm. A worker's close-out (step notes,
     artifacts, reply cards, lore) happens while the task is `ready_for_done` and the worker
     is still on the roster; its own `mark_task_done` passed the gate on entry and answers
     200, and the release that close performs is what ends its credentials. Like the other
     per-request cuts it does not tear down an SSE stream that is already open; the close
     enqueues the session STOP in the same call, and the stream ends with the session.

  6. **owner scope — the console page's browser keys.** An owner token that carries
     `channel_key_id` MUST be refused (401 `invalid token`) by every gated route while that
     channel key is not active: revoked, missing, or not readable (a failed read MUST refuse
     here). It does not matter how the request arrives, directly or through another channel
     key. Turning the console page off (`POST /api/channel/console-page`), `ocserverd
     channel-enforce off` and starting a server built with another page address than the
     one before revoke those keys, and so end exactly the sign-ins of the browsers that joined from the page.

     Every route that issues an owner token MUST decide the claim the same way: the claim of
     the owner token presented on the request, if it has one; else the channel key the
     request came through, when that key joined from the console page; else none. The two
     joins judge the key they have just stored. Without the first rule, a change of password
     sent through another channel key would turn such a token into one that outlives the
     page. An event stream already open with such a token ends within seconds of the
     revocation, also when it was opened through another key.

  For every other agent token — a `kind="warden"` credential, and any token on a member
  that has never reported waking — **expiry is not the only invalidation any more**: cut 4
  reaches them, and for a warden credential it is the only cut that does. Short of that,
  expiry remains the only one.

  🔴 **Cut 4 was, until T-80, a cut nobody could afford to make.** It reaches warden
  credentials and nothing got them out of its way: the renewal path (§1.4) existed and was
  wired, but its only trigger was an approaching expiry and a warden credential had none
  at the time, so it never ran. Pressing remove therefore meant every machine in the fleet losing its
  credential in the same instant, with no mechanism to give them new ones — which is why
  no key had ever been removed, and why "we can revoke a credential" was a sentence with
  no operation behind it.

  What T-80 adds is not a new cut but the **convergence** that has to precede this one:

  - The station records, per machine, WHICH ring key last verified that machine's
    credential — observed at the auth gate from the key whose HMAC matched, never
    reported by the machine. It is exposed as `token_key_id` / `token_key_current` on
    `GET /api/machines`. An implementation MUST NOT accept this fact from the machine:
    the answer gates an immediate, grace-period-free revocation, so an answer a machine
    can assert is an answer a stale or hostile machine can assert.
    ⚠️ **Its READERS are wider than the owner.** `GET /api/machines` sits on
    `principalMachine`, the LOWEST rank, so every authenticated principal — every agent
    and every warden, not just the cockpit — can read every machine's `token_key_id`.
    That is not a leak: key ids are drawn from crypto/rand and are never derived from key
    material (keyring.go states why deriving one would be a password oracle), so the id
    discloses nothing about the key. What it DOES disclose is how many distinct keys the
    ring is currently in use across. Accepted deliberately rather than overlooked; an
    implementation MUST NOT respond to this by putting the ACTIVE key id on the wire as
    well, which is the shortcut that would let a client compute `token_key_current`
    itself and would give the same fact a second home.
  - A machine observed on a key that is no longer signing is sent the `renew`
    warden-command (spec/sse.md), which carries no credential and no target — the station
    says GO, and the machine runs its own §1.4 renewal.
  - Convergence is therefore COUNTABLE FROM OUTSIDE and is the precondition for a
    removal: every active machine reading `token_key_current: true`. A machine that has
    not authenticated since the rotation keeps its previous value, which reads honestly
    as "nothing has proved this one moved" rather than as converged.

  ⚠️ **What this does NOT change**: removal is still immediate, still has no grace period,
  still takes every share-link `?sig=` produced under that key, and is still a human's
  decision with no timer. Convergence makes the press SAFE for the fleet; it does not make
  it reversible, and it says nothing about the links.

### 1.4 Credential renewal (`POST /api/machines/renew-credential`)

A machine MUST be able to replace its own credential without anyone reinstalling that
host. Reinstalling is the only way to change a machine's credential today, and it stops
the running daemon to do it — a cost that buys nothing when the credential is the only
thing that needed replacing.

- The endpoint MUST take **no request body and no target parameter**. The machine acted
  on is the caller's verified `sub`. "One machine cannot renew another's credential" is
  therefore a property of the request SHAPE, and an implementation MUST NOT satisfy it
  instead with a target field plus a comparison.
- It MUST refuse any caller whose member row is not an ACTIVE machine (`kind` = warden,
  roster status active). The route's principal class MUST NOT be relied on for this:
  the machine class ranks BELOW the ordinary agent class, so the choke that would admit
  a warden admits an ordinary agent too.
- On success it MUST mint through the same warden mint every install path uses, and
  answer the token, its `expires_in`, and the `machine_id` it is bound to.
- The previous credential MUST NOT be invalidated by the renewal. Verification is
  stateless, so both remain valid until they expire; renewal is additive. A caller that
  cannot persist the new credential MUST therefore still be running on the old one.
- A machine removed from the roster MUST NOT be able to renew. This follows from §1.2
  rather than from this endpoint, and an implementation MUST pin WHICH refusal answers:
  the roster-revocation refusal at the auth gate answers first, before the handler's own
  active-machine check is reached.

### 1.5 Renewal trigger — the credential lifetime setting (`auth.warden_credential_lifetime_secs`)

§1.4 says how a machine replaces its credential. This says WHEN, and it is a separate
contract because the two failed independently: the endpoint has existed and worked since
T-fc53's first landing, while nothing on any machine ever called it on a clock. The trigger
asked how much of the credential's ORIGINAL lifetime remained, which is `exp` minus `iat`,
and warden credentials carried no `exp` at the time (they carry one again since §1.6) — so
the question had no answer and the
implementation read "no answer" as "not due". Every warden in the fleet has therefore
answered "not due" on every poll since the feature shipped.

🔴 **The trigger MUST be a function of the credential's AGE, not of its remaining time.**
An implementation MUST derive it from the `iat` claim, which §1.1 requires on every token.
It MUST NOT require an `exp` to reach a verdict, and it MUST NOT treat a missing `exp` as
evidence that a credential is or is not due.

- A warden MUST renew when its own credential's age reaches **two thirds** of the
  configured lifetime. That is the same instant the remaining-time rule named ("under a
  third left"), expressed from the other end, so an implementation moving between the two
  MUST NOT change when a healthy fleet renews.
- The remaining third is the **retry window**, and it is what the two-thirds figure buys:
  a machine that is switched off, asleep or off the network for part of that window still
  gets a replacement. An implementation MUST NOT shorten the window below the point where
  it stops holding several attempts at that implementation's poll cadence — this is what
  the setting's floor exists to enforce, not tidiness.
- The lifetime is the DB setting `auth.warden_credential_lifetime_secs`, an owner-typed
  integer (seconds). It MUST be accepted anywhere in **86400 .. 34560000** (one day
  through 400 days, the §1.3 ceiling) and refused with a 422 outside it, by ONE predicate
  that the write face and the boot-time loader BOTH use — a value that saves MUST NOT be a
  value the next start refuses. Its default is **2592000** (30 days; owner 2026-09-08,
  card rc-f2b96594c621 「合，預設取 30 天（跟主線現在一致，正式站行為不變）」 — the
  production station has no row for this setting, so the default IS its behaviour).
  It MUST NOT be reduced to a pick-list: the reason to change it is to observe a renewal
  without waiting out a full lifetime, and the useful values are not the ones a list of
  four would contain (owner 2026-09-06).
- 🔴 **The setting is BOTH the renewal trigger and the expiry (§1.6), and an implementation
  MUST derive both from the SAME value.** This bullet used to say the opposite — "the
  setting is NOT an expiry, and an implementation MUST NOT make it one" — which was the
  contract while §1.6 had not landed; it is quoted rather than deleted because the two
  halves shipped separately and a reader may have met the earlier one. A renewal threshold
  taken from one number and an `exp` stamped from another is a fleet that renews after it
  has already been refused, and nothing anywhere would report it.
- Lowering the setting MUST NOT shorten any credential already issued. An `exp` is fixed at
  mint time, so a lower value reaches the fleet only through the credentials minted after
  it. What lowering DOES do immediately is move the renewal threshold under machines that
  are already older than it — see **Staggering** below.

**Reaching the fleet.** The lifetime lives only on the station, and the credential no
longer carries anything to derive it from, so it MUST be published:

- `GET /api/machines/credential-policy` MUST answer the current setting as
  `lifetime_secs`. It MUST take no target and MUST return the same answer to every
  caller — an answer that varied per machine would be a second copy of the rule to keep in
  step with the setting. It MUST sit on the same principal floor as
  `POST /api/machines/renew-credential`, since the same caller asks it one poll earlier.
- 🔴 **A warden that cannot read it MUST still renew.** An unreachable or absent policy
  endpoint — a station not yet upgraded answers 404 — MUST leave the machine on its last
  known lifetime, or on a built-in default equal to the shipped one, and MUST NOT be
  treated as an error, logged per poll, or allowed to stop renewal. The station publishes
  a number; it MUST NOT be the thing that drives the fleet, because a machine whose link
  to the station is broken is exactly the machine that must not silently stop renewing.
- The threshold and the stagger below MUST be computed on the WARDEN from that one number.
  An implementation MUST NOT split the rule across the wire by serving a pre-derived
  renewal age: half the rule on each side is two things that can disagree with nothing
  able to detect it.

**Staggering.** Lowering the setting moves the threshold under every machine in the fleet
in the same instant, so all of them become due on their next poll (owner 2026-09-06: told
and accepted, with a stagger promised).

- A warden MUST offset its own renewal moment by a **stagger derived from its own machine
  id**, bounded by a fixed window.
- The stagger MUST be stable for a given machine — the same value on every poll and across
  restarts. A freshly drawn random offset per poll MUST NOT be used: it re-rolls the
  threshold each time, so a machine near the boundary flickers between due and not-due and
  the fleet is spread by luck rather than by design.
- The stagger MUST be small relative to the retry window it delays into, and MUST NOT be
  able to exempt a machine from renewing: it moves the moment, it never cancels it.

**Ordering (T-fc53).** This section landed BEFORE §1.6, and deliberately: with no `exp` in
play, a renewal that never fires and a renewal that fires too often are both survivable,
and neither takes a machine off the network. The precondition that ordering was written
with — that an expiry MUST NOT land before a renewal has been observed to run end to end
on a real machine — is recorded in §1.6, which is where it now applies.

### 1.6 Credential expiry — warden credentials carry an `exp` again

§1.5 says when a machine replaces its credential. This says what happens if it does not.

Warden credentials were permanent (no `exp`) between the freeze and T-fc53. They are not
any more.

- Every warden mint surface in the §1.3 table MUST stamp `exp = iat + auth.warden_credential_lifetime_secs`,
  read from the LIVE setting at mint time. There MUST be exactly ONE warden mint and every
  install and renewal path MUST go through it; an implementation MUST NOT let a caller pass
  a lifetime in, because five callers with a lifetime argument is five places the number can
  disagree with §1.5's threshold.
- The response's `expires_in` MUST be that same lifetime. `expires_in=0` is no longer a
  sentinel for "never" on any warden route.
- 🔴 A credential minted WITHOUT an `exp` MUST still verify. Every machine installed before
  this landed is holding one, and refusing it takes that machine off the fleet with a hand
  re-install as the only recovery. An implementation MUST NOT add a "warden credentials
  must carry an exp" check anywhere, and MUST NOT read the absence of `exp` as evidence
  about renewal (§1.5).
- Lowering the setting MUST NOT shorten a credential already minted, and an implementation
  MUST NOT add a second expiry check that compares a live setting against a token's `iat` to
  achieve that effect. The `exp` in the token is the whole contract.
- The lifetime MUST be at least three times the §1.5 retry window an implementation's poll
  cadence needs — which is the same statement as §1.5's floor, from the other end. The
  floor is what makes the two consistent, and an implementation MUST NOT widen one without
  the other.

**The two conditions this MUST be read alongside.** Neither has, or can easily have, a
mechanical guard on this station; both are recorded here because an implementation that
does not know them will read the machinery above as self-sufficient, and it is not.

1. **A signing key MUST remain on the ring for at least two thirds of the lifetime after it
   stops signing, unless the fleet is known to have converged.** A warden replaces its
   credential at two thirds of the lifetime (§1.5), so that is how long the last credential
   signed by a stepped-down key can still be in service — 20 days at the default. Removing
   the key before then refuses every machine still holding one, at once, with no grace
   (§1.3 cut 4). The instrument is `token_key_current` on `GET /api/machines`, not the
   calendar: removal is safe when every machine has come back on the current key, and
   unsafe otherwise however many days have passed. Turning on enforce mode (§1.2) breaks
   this condition on purpose: every key leaves the ring at once, and a machine that joined
   the encrypted channel recovers by asking for a new credential through the channel
   (`POST /api/channel/machine-credential`), while one that has not joined could not reach
   the station under enforce mode in any case.
2. **A machine off the network for longer than its retry window now loses its credential
   permanently** — the last third of the lifetime, 10 days at the default. This is NEW with
   the expiry: while credentials were permanent, a host that missed every renewal for a year
   came back and kept working. It now comes back, is refused, and needs a re-install by
   hand.

⚠️ **Nothing on the station reports a machine whose renewal has stopped happening.** There
is no pass, no band and no alarm; the first symptom of either condition above is a host
nobody can reach. An implementation adding one would be adding a guarantee this contract
does not currently make.

⚠️ **The precondition §1.5 was written with.** That section states that giving warden
credentials an `exp` again MUST NOT land before a renewal has been observed to run end to
end on a real machine, for exactly the reason in the paragraph above. This section is that
change. Whether the observation was made is a fact about a deployment, not about an
implementation, and this spec cannot assert it — it is recorded here so that the condition
is not lost by having been satisfied on paper.

## 2. Boot context — the assembly

The single shared fold both boot paths use (`POST /api/bootstrap` and the reconcile START
payload) — they MUST produce byte-identical context for the same inputs.

The cockpit's staff preview, `GET /api/members/{member_id}/boot-context`, is a third
reader of the same member fold: for the same member it MUST serve the context the START
payload would carry at that moment (that member's 傳承, its runtime's 啟動步驟), and it
mints no token. It answers 404 for an unknown, removed, outsource or machine id, and when
the member's role no longer resolves.

### 2.1 Role resolution

`role_key := explicit role param → member.role_key → "assistant"`. The
resolved role folds as: owner overlay (non-tombstoned) wins; else the file seed; neither →
fail (HTTP 404 on the bootstrap endpoint; the reconcile producer fails closed with no START).
The user-custom block folds from the owner's user-context row; absent/tombstoned → empty.

### 2.2 Assembly order — normative

The boot context is these blocks, in this order, joined into one document:

1. **系統互動** — the shared system-interaction file seed;
2. **使用者語言** (`# User Language`) — which language the member writes to the owner in,
   the `user_language/global` boot document (folded: owner edit ⊕ seed). Its seed depends on
   the `display.language` setting: `zh` gets the Traditional Chinese default, anything else
   (`en`, or `""` = never set) the English one. An edit is used whatever the setting; a
   write whose text equals either default (ignoring leading and trailing whitespace) is
   stored as a reset, so the document follows the setting again. It is editable with
   developer mode off. It is followed by the `term_glossary/global` document (folded: owner
   edit ⊕ seed; locked while developer mode is off, like the other boot documents), a
   table mapping the English names the boot documents use to the Chinese names of OffiCraft
   features (their screen names, plus a few names people use that no screen shows) — only OffiCraft's own terms and the terms the Global Context uses, not generic labels such as Settings or Theme (its seed is generated from the same rows as `spec/term-aliases.json`). A document whose folded text is blank is left out; the block is
   dropped only when both are blank.
   It is read when the fold is assembled, so a language change or an edit reaches each
   member at its next boot; a running session is not notified;
3. **使用者自訂** — the owner's additive block;
4. **角色定義** (`# Role:`) — what this role does;
5. **判準** (`# Insight`) — how this role weighs things;
6. **傳承** — for a member fold, the `everyone` entries followed by that member's
   own `agent` entries, under one `lore_cap_chars_role` budget. A fold with no member
   (`POST /api/bootstrap` with only a `role`) has no member id to key by and omits the
   whole block, `everyone` included; it never reads lore by role.
7. **啟動步驟** — the boot-sequence file seed, selected by the READER'S OWN runtime
   (`claude | codex`, blank folding to `claude`), and carrying that runtime's 執行環境
   section. It is LAST — the recency-authoritative tail — and nothing may be appended
   after it.

Blocks 4-5 are the persona. Three blocks are dropped entirely when they fold blank —
使用者自訂, 判準 and 傳承 — so a role that has never written a 判準 simply has no such section,
rather than an empty heading.

**The remaining assembly rules are deliberately not restated here.** The exact section
titles, string formats, separator and trailing newline, and the seed placeholder
substitution live in the implementation (`buildBootContext`) and are pinned byte-for-byte
by `conformance/test_lifecycle.py`. That suite is what a rewrite must satisfy for those;
this list is only the shape. A prose copy of formatting details is a second source that
goes stale in silence — this very section did exactly that when 判準 was added to the
fold and the list here was not updated.

An outsource worker's boot context is this same document **with the persona removed** —
it has no role, so it carries no 角色定義 and no 判準 — in this same order (使用者語言
included, byte-identical to staff's), with no outsource-specific document of any kind. 使用者自訂 used to sit at the end of the
persona, just before 啟動步驟; T-4595 moved it above the persona so that the staff and outsource
assemblies would line up, leaving the persona as their only difference.

"No outsource-specific document of any kind" is normative and exhaustive: the outsource
assembly MUST NOT carry an outsource overlay seed, an identity block, the worker's bound
task, its task manual, or a second copy of the runtime's execution-environment
instructions. Identity is supplied the way it is for staff (the launcher's appended system
prompt); the task and the manual are fetched by the worker itself after boot, so a
boot-time copy could only be a stale snapshot. Byte-for-byte, the outsource context equals
the staff context with the persona removed, and that equality is the testable form of
this paragraph.

The seed `.md` files under the repo-root `seeds/` are language-neutral assets; a rewrite MUST
consume the same files (byte-for-byte block content equality is testable across
implementations).

### 2.3 Bootstrap response token

`POST /api/bootstrap` returns a freshly minted member JWT only when `member_id` was supplied
(a warden spawn); a request with only a `role` (no `member_id`) MUST get `token: null`.

## 3. In-memory lifecycle stores (restart amnesia is contract — one named exception)

These stores are **volatile by design** (state-model.md 大原則: observed state never enters
the DB). A rewrite MUST keep them ephemeral — persisting any of them is a behaviour change.
**One narrow, deliberate exception**: the warden-command FIFO mirrors the `update` verb (and
only that verb) to a durable table, because that one command has no compensating re-decision;
the row is written on enqueue and forgotten when the frame reaches the socket. Nothing else
in this section may be persisted, and the mirror stores an ORDER, not observed state. The
cost folds described below the table do not persist a store either: they write accounting
figures into member columns, and the telemetry store still starts empty:

| store | keyed by | written by | read by | restart semantics |
|---|---|---|---|---|
| context gauge (inventory #3) | verified caller `sub` | `POST /api/agent/context` (merge: MUST NOT clobber `boot_ts`; stamps `context_pct`, `rate_limits`, `ts`, `context_pct_ts`); SSE connect stamps `boot_ts` | context-high band, auto-recycle, monitoring fold | empty on restart (honest-empty; reporter refills) |
| session activity | verified caller `sub` | `POST /api/agent/activity` (whole-snapshot REPLACE, not merge); each entry keeps the reporting token's `iat`, and a report on an older token than the stored one's is dropped; `POST /api/self/waking` deletes the entry only when an older token than the caller's wrote it (a caller token without `iat` deletes it unconditionally); a report whose derived `MemberDTO.activity` differs (ignoring `ts`) sends an owner-only `member` patch | `MemberDTO.activity`, served only on the owner's reads and only while `presence` is `online` or `stopping`, or `waking` when the entry is the booting session's own: on a token newer than `agent_iat_floor` and issued no earlier than the second of the wake's `waking_since`, or at the floor once that session has itself reported waking since `waking_since` (an entry on an older token is not served; tokens issued in the same second are not told apart) | empty on restart: `activity` reads null until the session reports again; a `waking` session that had already reported waking before the restart reads null until it is `online` (the record of its wake is in memory too) |
| warden telemetry (inventory #5) | verified caller `sub` | `POST /api/monitoring/telemetry` — partial-report MERGE: only supplied fields (`rate_limits`/`tokens`/`hardware`/`cost`/`effort`/`runtime`/`runtimes`/`self_update`/`command_result`, `machine`/`account` tags) overwrite; `model_call` is the one block that does not overwrite: its success time and its failure are each merged with the stored one by keeping the LARGER time, so a repeated, reordered or lost report changes nothing; a machine's `self_update` carrying `refused` (`reason` `no_signature` / `bad_signature`, `program`, `at`) is added to the stored one, tells the Owner through the assistant once per machine and reason, and is cleared by the next `self_update` without it; a merge that changes a member's `model_call_warnings` sends that member's patch, and a stored `rate_limit` failure carrying `resets_at` pushes once more when that time passes; `runtimes` is a value-free provider readiness map and MUST NOT contain credential material; an all-absent body is 400 | monitoring fold; disconnect-edge bank and runtime-capable placement; `model_call_warnings` / `model_call_last_success_ts` and the account card's `limit_reached` | empty on restart; the next `cost` report is measured against `member.session_cost_banked`; a purely-banked account disappears from the monitoring fold until re-reported (honest-empty by design); both model-call times are forgotten, so `model_call_last_success_ts` reads 0 and no model-call warning shows until the next report |
| reconcile store (inventory #7) | member id | producer tick (per-member reconcile state: `last_command`, `last_command_at`, `stop_deadline`, attempts/backoff/circuit) | producer tick | forgotten on restart → the "awaiting presence"/dedupe windows reset; the next tick re-decides from presence (self-healing) |
| runtime-login relay | login id (one in flight per machine + runtime) | owner/admin start, code, cancel; the machine's own warden report (`POST /api/monitoring/runtime-login`) | `GET /api/machines/{machine_id}/runtime-login/{login_id}`; `runtime_login` signal | empty on restart (every login reads 404); the auth URL, the pasted code and codex's one-time `user_code` are never written anywhere, and `login_*` frames are never mirrored to `warden_command_queue`. The relay is NOT gated by `--no-reconcile` (§4.1): it is an owner action, not this producer's dispatch |
| runtime-upgrade relay | upgrade id (one in flight per machine + runtime) | owner/admin start; the machine's own warden report (`POST /api/monitoring/runtime-upgrade`) | `GET /api/machines/{machine_id}/runtime-upgrade/{upgrade_id}`; `runtime_upgrade` signal | empty on restart (every upgrade reads 404); `runtime_upgrade` frames are never mirrored to `warden_command_queue`. NOT gated by `--no-reconcile` (§4.1), for the same reason as the runtime-login relay |
| warden-command FIFO (inventory #6) | warden member id | producer dispatch | SSE warden band | pending frames dropped **for every verb except `update`**, and re-folded next tick from observed presence; `update` alone has a durable mirror (`warden_command_queue`) and is restored into the FIFO on restart, because nothing re-derives "the owner asked this machine to upgrade". START is excluded on top of that — its `args` carry a live `member_token` (spec/sse.md §7) |

**Cost is a dual-state field**: `cost` lives live in telemetry (memory) and is folded into
the durable `member.banked_cost` on the last-disconnect edge (spec/sse.md §5.2), on the
stop paths, on a waking report and as the station goes down. Each fold pops the live
figure before its write, so a re-fired edge finds nothing to bank; a rewrite MUST keep
that exactly-once property. Reported `cost` is cumulative per session and a session
outlives its stream, so a fold banks only the part above `member.session_cost_banked` —
how much of the running session `banked_cost` already holds — and writes the new figure
there in the same statement. That column is an accounting figure and never on the wire.
A report below it is a new session counting from zero. A waking report starts one too: a
live figure reported on an older credential than the waking one is what the previous
session left unbanked and is banked first, in the same write; a figure reported on the
waking credential or a newer one already belongs to the new session and is not. A `cost`
report on an older credential than the one that reported the stored figure is dropped,
the same rule as the session activity store. A cost
reset zeroes both columns, so the running session is banked from zero from its next
report on.
Known gaps, each under-counting or double-counting one session:
- A late report whose figure is below what its own session has already banked reads as
  a new session, and that session's whole figure is banked again.
- A new session that reports before its waking report replaces the previous session's
  live figure, and the previous session's later reports are dropped, so whatever the
  previous session had not banked yet is never banked.
- Two credentials issued in the same second are not told apart (the `iat` is whole
  seconds), so the two rules above that compare credentials treat both sessions as one:
  at the waking report the previous session's unbanked figure is taken as the new
  session's and is never banked, and a previous-session report after the new session's
  first one is not dropped.
On the wire, `cost` is the live figure and `banked_cost` is the column without the part of
that live figure already banked; with no live figure, `banked_cost` is the whole column. So
`cost` + `banked_cost` is everything reported so far, the same before and after a drop and
after a reconnecting session reports again. After any restart, including a crash that
skipped the shutdown fold, a session's next report is measured against the column, so a
session that keeps reporting loses nothing; a crash still loses what a session reported
only to the dead process if it ends before reporting to the new one.

Identity-from-token: both ingest stores MUST key on the **verified token `sub`**, never a
self-reported agent id. A non-numeric `context_pct`, or
a wrong-typed telemetry field, is a flat **400** (not 422) — **EXCEPTION**: the
telemetry blocks whose nested shape the spec DECLARES (`hardware` / `claude` / `runtimes` /
`model_call`) are typed as objects, so a non-object THERE is refused by the decoder as a **422**
before the handler runs. The undeclared blocks (`binaries` / `rate_limits` / `tokens` /
`command_result` / `self_update`) still answer the flat 400, and so does the all-absent body
— `{}` and `{"hardware": null}` alike, because a JSON null decodes to an ABSENT field, not
to a wrong type. The split is where the refusal happens, not how strict the wire is: the
CONTENTS of `hardware` / `claude` / `runtimes` stay permissive (`additionalProperties` true — an unknown nested
key must still land, see `TestHandleIngestTelemetry_UndeclaredNestedKeyStillLands`), and an
empty `hardware: {}` is a 200, because a report whose every probe failed is still a sample.
`model_call` is the exception whose CONTENTS are strict too (`additionalProperties` false):
an unknown nested key or a wrong-typed time is refused by the decoder as a **422**, and a
`last_failure.kind` outside `auth` / `rate_limit` / `server` / `other` (absent included) is a **400**.
The whole table is executable in
`server/ocserverd/api_monitoring_test.go::TestHandleIngestTelemetry_WrongTypedBlockStatusTable`,
so this paragraph can only drift from the wire across a red test.

Their nested VALUES stay permissive too, and that is a separate decision from the one above
(T-aad2). A declared key carrying the wrong TYPE — `hardware: {"cpu_pct": "47"}` — is a
**200**, stored verbatim: refusing it is the same fail-closed tightening the owner ruled out
for these blocks (rc-55861dd893c6), and its blast radius is the whole heartbeat, not one
field. What changes is that the READ path no longer hides it. `MonitoringMachineDTO.
hardware_invalid` names the declared keys of the SERVED sample that arrived unreadable, so
"measured but unusable" stops being byte-identical to "never measured" — the same job
`hardware_stale` does for the expired case, and the reason all three blanks are now tellable
apart. Honest-empty for a clean, stale or absent sample; key names only, never the offending
value; per key, because one broken probe says nothing about its siblings; and NEVER for an
undeclared key, which has no declared type to violate. The producer side of the same
contract is a CI guard over our own payloads
(`cli/ocwarden/telemetry_wire_test.go::TestWardenTelemetryValueTypesMatchFrozenSchema`) —
it constrains the warden, not the wire.

**Coverage, exactly** — the three declared blocks are protected by three different
mechanisms, and conflating them sends the next reader to the wrong place:

| block | wrong-typed nested VALUE | why |
| --- | --- | --- |
| `runtimes` | **400 at ingest**, per key (`installed` / `logged_in` / `version`) | pre-existing handler validation; the value never reaches the store, so a read-side marker there could never fire |
| `hardware` | **200, stored, and NAMED on the read side** (`hardware_invalid`) | nothing is refused (owner ruling), so the read path is the only place it can surface — and it is the block the cockpit renders values from |
| `claude` | **200, stored, read back as null, SILENT** | the remaining hole. Only guard is the warden-side CI test over OUR OWN payloads, so an older or third-party warden drifting there is invisible at runtime |

That last row is known, deliberately out of scope here, and tracked separately. The
read-side marking is `hardware` only because that is where the cockpit reads values from
(MonitorPage's machine table joins registry rows for identity against THIS fold for every
hardware cell; `MachineDTO` carries no hardware at all).

## 4. Reconcile producer — the decision surface

The server owns desired-state reconciliation; the warden is a stateless executor. Commands reach the warden over the SSE warden-command band
(spec/sse.md §7).

### 4.1 Cadence and candidates

- A background tick MUST run every **30 s** and is **always on in production**. Since
  T-14 item 5 there is ONE cadence loop, not two: it runs the reconcile half
  (`runReconcileTick`) and then the outsource half (`runOutsourceTick`), each under its own
  lock and never both at once, and each half is skipped when ITS serve flag is passed.
  `--no-reconcile` is the shadow-deployment kill-switch for THIS producer: it disables it
  WHOLESALE (its half of the cadence tick AND every event-driven warden-command dispatch it
  owns), which
  covers **every command this producer DISPATCHES** at a staff-member or warden row — START,
  STOP, UNINSTALL, and the machine-upgrade `update` kick (`api_machines.go`). Every
  member-facing HTTP verb funnels into those seams.
  🔴 **Two holes, and neither flag closes them.**
  (a) **Restore is not dispatch.** The durable `update` mirror (§3) is rehydrated into the
  FIFO at assembly (`BindWardenCommandStore`, wired unconditionally before the flag is even
  read) and drained onto the first warden that connects, with no flag consulted on either
  side. So a shadow assembled over a copy of production data — which, on a flagged shadow, is
  when that table is non-empty at all, since the flag blocks the only path that mints such a
  row — can still deliver a pending upgrade kick to a real machine. Three things
  BOUND this without closing it: rows older than the 24 h `wardenCommandTTL` are swept before
  the restore; the frame is addressed to one warden's own id, so it drains only if that real
  warden connects to the shadow; and the kick is idempotent at the warden (content-hash swap
  oracle, spec/sse.md §7).
  (b) **Outsource workers.** Worker spawn and stop dispatch (`worker_spawn.go`) never consults
  `--no-reconcile`; the mirror flag `--no-outsource` gates only the assignment PRODUCER
  (`outsourceTickNow`, plus that producer's half of the cadence tick). Everything else that reaches
  `respawnWorkerForOwnerOp` / `sendRobustStop` consults **neither** flag — the owner verbs
  (restart, model change, relocate, stop, refocus), a task terminate that dismisses its
  workers, and the worker's own `report_stopped` — so a shadow server with both flags set
  still spawns and kills real worker sessions. This list is not exhaustive; the invariant to
  rely on is the negative one: **the flag gates the reconcile producer and nothing else.**
  What "the producer" covers is wider than dispatch, including: its dispatch seams; the
  desired-state control writes that ride the same posture (`consumeUninstallOnDisconnect`
  enqueues nothing and is still gated); the row stamps the decide pass itself performs
  (`stampWakeObservability`, `stampMemberPlacementBlocked`, and — T-14 #4 — `armDecidedHandover`,
  which opens a relocate wind-down epoch on the row); the one HTTP kick that borrows it
  (`api_machines.go`); and — because the whole reconcile HALF of the cadence tick is skipped —
  every roster pass that half runs BEFORE it decides anything (context-high recycle stamping,
  stale-stopping clears, uninstall-intent consumption,
  lapsed-receipt sweep). Each of those passes persists real member rows. A
  rewrite that gates only the dispatches leaves every one of them running against real data.
  A shadow deployment must keep those paths away from real machines by some other means;
  there is no flag for it today.
  Each flag is a deployment-mode flag, not a production control — nothing in the frozen wire
  contract turns them on or off, and no API surface exposes them.
  (Appendix B #1 records the freeze-time state, when the flag did not yet exist.)
- An event-driven immediate tick for one member fires on activate/deactivate;
  it MUST share the cadence's reconcile store
  and be serialized with it (one tick mutex) so the two never race — a START recorded by the
  instant tick makes the next cadence tick a no-op (idempotent, no double spawn).
- Candidate set per cadence tick: every ACTIVE non-warden member, plus any ACTIVE warden
  whose `desired_state == "uninstall"` (wardens are never spawn/stop candidates — no warden
  reconciles another warden). A dismissed staff member is not a candidate, but the tick still
  steps the robust-stop ledger for it, so the STOP its dismissal sent keeps being re-sent while
  it is owed. Nothing else is computed for it (no decision, no session-gone collect of §4.3), so
  the only STOP it is sent is that one and its re-sends. The ledger drops a landed STOP on the
  first offline sample (a parked one keeps being re-fired until a warden takes it, §4.3); a
  session that comes back after that is not stopped
  by the tick but by the SSE stop gate, which refuses a removed member's handshake with a
  409 (every other request of its is refused 401 by §1.3 cut 5), and the agent's listener
  ends its own session after a run of 409s.
- The tick loop MUST survive any single tick fault (log and continue).

### 4.2 Inputs

Per member: `desired_state` intent (`online | offline | uninstall`; junk-safe parse — any
unrecognised value MUST be treated as `offline`, fail-safe never-spawn),
`restart_after_stop` — the SECOND owner intent, split out of `desired_state` (T-14 項目 7,
owner 2026-08-30 `rc-bc1b029a3aa2`): `desired_state` answers 「下線用多強」 and this answers
「下線之後要不要起來」. Not on the wire; see §4.3,
the persisted runtime (`claude | codex`; absent/blank legacy rows fold to `claude`),
the live `online` fact (**the SSE hub's `is_online` is the single online truth**),
`refocus_since`, the agent-reported stopped fact, and the selected machine's volatile
runtime capability report.

### 4.3 Decision rules (pure state machine)

**desired_state=online**:

- online ∧ no refocus marker → converged: no command; failure bookkeeping MUST reset.
- ¬online ∧ a START in flight (`last_command==START` within `start_timeout`) → wait
  ("starting: awaiting presence"). An owner 喚醒 (staff or worker) or worker handover sends its
  stop to the machine that START was sent to as well as wherever the kill chain points; a stop
  that reaches that machine ends the START: `last_command` becomes STOP, so the same tick
  dispatches a fresh START instead of waiting (backoff and the circuit breaker below still
  apply), and 喚醒 answers no `activation_pending`. A stop parked on that machine (re-fired by
  the tick) counts as reaching it. A stop that does not reach it ends nothing, and
  the START is waited on as above; 喚醒 then answers `activation_pending` with a
  `warden_unreachable` reason naming the machine the START is still booting on. Every other
  staff out-of-band robust STOP (取消喚醒, 強制停止, report_stopped, dismissal) also reaches the
  machine a START is still booting on, as a worker's does through its spawn target; 取消喚醒
  goes through the same call as 喚醒 (the reconcile right after it clears that START either way).
- ¬online ∧ START timed out → register a failure that arms exponential backoff
  (`min(base·2^(attempts−1), cap)`) but MUST NOT count toward the sticky circuit breaker
  (a silent timeout is indistinguishable from an at-most-once delivery miss). Circuit-open → no respawn until cooldown; cooldown lapse
  half-opens with a fresh retry budget (attempts reset).
- ¬online, clear of backoff/circuit → dispatch **START**. The START payload MUST be built
  server-side: fold the persona via the shared boot core (§2) + mint the member JWT (§1.3)
  + include the normalized runtime. The payload is otherwise provider-neutral and the
  warden selects the Claude or Codex adapter from that field;
  a missing/inactive member, unknown role, or missing secret MUST fail closed — no START,
  state not advanced.
- online ∧ `refocus_since > 0` → **recycle** (§4.5).

**desired_state=offline** — the one-command model:

**This arm runs NO CLOCK.** Owner ruling 2026-08-16 (card `rc-27d1710174dd`, option ①):
「不要兜底：只有你按強制下線才收它」. The server does not arm a deadline here and never
decides that time is up.

- ¬online ∧ a graceful stop epoch nobody has collected (`stopped_since = 0`, not
  force-stopped) → the session dropped without reporting. It is **not** converged yet: the
  member stays `stopping` and nothing is sent until it has been offline **continuously for
  120 s** (owner ruling `rc-dbee69264859`, anti network blip; a reconnect restarts the
  window, and so does a START dispatch — a boot cancelled before it ever connects must
  not inherit the previous stop's offline run). Then the tick latches `stopped_since` and sends one STOP down the kill chain to
  clear any residual session — a robust STOP recorded in the robust-stop ledger (below: re-fired until a
  warden takes it), with `boot_ts` cleared only as `robustStopEffectOf` allows. This is the
  same judgement and the same send (`stopResidualSession`), from the same code, the outsource
  tick makes for a stopped worker. It is a confirmation window on an observed disconnect, not
  a deadline on the close-out: a member that stays connected is still never collected by
  time.
- ¬online otherwise → converged; reset bookkeeping.
- **On any ¬online sample, before either bullet above, a queued 重啟 is spent**
  (T-14 項目 7): if `restart_after_stop` is set, THIS edge clears it, flips `desired_state`
  back to `online` and clears the wind-down anchors, so the same tick takes the §4.3
  `desired_state=online` arm and STARTs the member. `forced_stop_at` is deliberately kept —
  it records the session BEFORE this one. A 重啟 verb (改機器 / 換 model) arriving
  while a stop is in flight (`stopping_since > 0`) is what sets the flag: the stop keeps its
  rung and its anchors, and only 「起來」 is added — 「沿用強硬下線規則 但是附加上線規則」.
  A 重啟 verb on a member merely AT REST (never asked to stop, `stopping_since = 0`) still
  only saves (T-ed79 #4/#14). 重新聚焦 is not a 重啟 verb here: on any member wanted
  offline (stopping, stopped or at rest) it answers **409** and writes nothing, staff and
  outsource alike — 喚醒 is how such a member comes back. Both 重啟 verbs leave
  `last_op=start` with `last_op_ok=true` and a note — never a failure — staff and outsource alike: `restart_queued`
  while the session is still online (the stop is running), `restarting` when it is already
  gone (the flag is spent at once by the relocate, and by the next tick after a
  model change; the spend itself notes `restarting` unless that note is already there), and
  `held_down` for the member at rest (「press 喚醒 when you want it to run」). 喚醒 clears
  any of the three, so the next line is the warden's own START result.
- online → the member is `stopping` and the producer dispatches **NOTHING**, indefinitely.
  The agent has been handed the offboard sequence and is working it; a clock here would
  cut off a session that was told there is no countdown.
- Collection **on this online arm** has three sources, and the server arms none of them:
  1. **the agent's own `report_stopped`** — that call itself dispatches the SINGLE robust
     **STOP**, event-driven, not on the next tick;
  2. **the owner pressing 加速停止** (T-ed79) — `POST /api/members/{id}/accelerated-stop`
     re-stamps `stopping_since` and writes `refocus_op = accelerated_stop`, so `decideDown`
     sends the robust **STOP** at `stopping_since + stop.accelerated_grace_secs` (and every
     `stop_retry` after while the session stays connected) and `offboardKindOf` quotes that
     same instant to the agent. The member is collected, as on the offline arm, once the
     session has been offline for the whole confirm window; staff and outsource workers run
     this same `decideDown` (owner 2026-10-04 `rc-0e0ee29bc6e6`). Once the agent's
     `report_stopped` is collected the clock sends nothing more: the robust STOP that report
     dispatched owns the kill and its own re-send. This does NOT reopen `rc-27d1710174dd`: the
     ruling is about the SERVER deciding time is up, and nothing here arms without the
     owner's press; and
  3. **the owner pressing 強制下線** — the SAME command, it only skips the waiting.
  (A member still `waking` is a different case and is NOT covered by this arm: deactivating
  a wake that has been dispatched but never connected force-stops it outright — nobody is
  inside being told anything. See §4.2 and `docs/design/offboard-flow.md` §三.)
- There is no separate force-kill RPC either way: the warden self-escalates the kill.
- 🔴 **An OUTSOURCE worker now has all three arms too (T-ed79, owner 2026-08-21
  「往正職靠：外包那顆改成優雅停止，強制殺移到第三顆按鈕」).**
  ⚠️ **T-197 folded the worker-namespaced routes away — the VERBS are unchanged, only the
  paths are.** A worker is reached through the member route for the same verb
  (`/deactivate` for 停止, `/force-stop`, `/accelerated-stop`, `/refocus`, `/relocate`,
  `/activate` for 喚醒, `PATCH /api/members/{member_id}` for 換 model). The stop verbs
  (`/deactivate`, `/accelerated-stop`, `/force-stop`, `/api/self/stopped`) are ONE function
  each for both kinds (`member_stop.go`); the other verbs still dispatch on
  `kind == outsource` into a worker body. Read every old `/api/outsource-workers/{id}/…`
  path below as the member route named next to it.
  `POST /api/members/{member_id}/deactivate` on a worker is a GRACEFUL close-out: it sets
  `desired_state=offline`, stamps `stopping_since`, clears any in-flight refocus epoch,
  fans the 〈停止〉 notice at the worker's own session and **returns**. It does **not**
  kill and it does **not** stamp `forced_stop_at` — that anchor is what keeps the FORCED
  verb silent, and this verb's whole point is that the notice arrives. The 收口 is the
  worker's own `report_stopped`, exactly as on the staff 下線 arm. An OFFLINE worker (no
  session to hear the notice) still takes the immediate kill.
  ⚠️ **The kill moved, it was not removed**: it is now
  `POST /api/members/{member_id}/force-stop`, which stamps `forced_stop_at` **and**
  `stopping_since` (T-c996's pairing, unchanged) and says nothing. The middle rung
  `POST /api/members/{member_id}/accelerated-stop` covers BOTH worker arms — it used
  to 409 on a `desired_state=offline` worker, which was right while 停止 killed on the
  spot and would be a dead rung now.
  ⚠️ **The gap this bullet used to record is closed**: there IS now a verb that gives an
  outsource worker the graceful 下線 a staff member gets, and it is the one named 停止.
- ✅ **The second outsource gap is closed (T-fe5e, owner 2026-08-19 `rc-5c478001de8a`)**: an
  outsource **重新聚焦** used to be collected on a flat 120 s clock — `autoHandoverWorker`
  (`worker_spawn.go`) timed a worker's in-flight handover out at
  `refocus_since + StoppingTimeoutSecs` and **never read `refocus_op`** — while the notice
  that worker was sent said nothing about time. Both the in-flight arm and the worker's member DTO's
  `refocus_deadline` now read the SAME `refocus_op`-aware judgement the staff side reads —
  each at its own layer, not both through both: the in-flight arm asks `recycleGraceFor`
  directly, while the DTO asks `winddownDeadlineOf`, the two-axis expression that wraps it
  (`recycleGraceFor` on the 下線 axis, `refocusDeadlineOf` on the 換手 one). So 重新聚焦 runs
  no clock on either kind. (T-ed79 then widened that set:
  the only causes left on a clock, staff or worker, are `context_high` and the
  owner-pressed `accelerated_stop`.) The owner ruled the two kinds identical and rejected the asymmetry argument that had
  been offered for keeping the clock (「如果正職只有一個任務 那跟外包的代價不一樣嗎」): a
  staff member holding a single task pays exactly what a worker holding one pays.
  ⚠️ **That parity was half-kept until T-14 item 3**: the worker's member DTO read only the 換手 axis
  (`refocusDeadlineOf` on `refocus_since`), so an owner-pressed 加速停止 on a **下線** worker
  — which re-anchors `stopping_since`, not `refocus_since` — quoted `refocus_deadline = 0`
  while `runOutsourceTick`'s stop arm was collecting it at `stopping_since + grace`. Neither
  the cockpit nor the worker's own notice was told about a clock that was running. The DTO
  now calls `winddownDeadlineOf` — the member face's own two-axis expression — on the
  `memberFromWorker` projection its presence word already goes through.
  ⚠️ **What that ruling costs, stated rather than buried**: a worker that never answers its
  stopped report now waits indefinitely, holding its task with it. The exit is the owner's
  own hand — the same escalation the staff side has, and since T-ed79 the same three rungs:
  停止 → 加速停止 → 強制停止.
- 🔴 **Neither of those two paths goes through the producer's own discipline.** Both go
  through `dispatchRobustStopNow`, which does NOT write `last_command` /
  `last_command_at` — so the producer's de-dupe/re-dispatch discipline below never engages
  for them. **It is not one-shot, though:** every dispatch from there is recorded in the
  robust-stop ledger (`stop_ledger.go`, one record per id, shared by staff and outsource
  workers). A STOP that landed is re-sent by the cadence once the session it aimed at is STILL
  alive past `stop_retry` ("alive": connected, and either the STOP was a broadcast, the
  connection names no machine, or it names the machine the STOP was aimed at). A STOP no
  warden took is never dropped: one aimed at the machine the kill chain named is parked there
  and re-fired every tick until that warden takes it; a broadcast every warden refused, or a
  STOP with no target at all (no source names a machine and no warden is online), is parked
  as a broadcast and re-resolved through the kill chain every tick, so it goes out the moment
  a warden can take it. A broadcast stays a broadcast even when it listed a single online
  warden. Whether a caller counts the session stopped is separate: only a STOP that landed,
  or is parked on a named machine, reached anything (`robustStopEffectOf`, one judgement for
  both populations: only then is `boot_ts` cleared, and only a STOP that reached the booting
  START's machine supersedes it). A collect stands either way — staff and worker,
  stopped-report, handover and session-gone collect alike (owner rulings `rc-b08d49dc3b03`, `rc-ae3f9765a6f5`):
  the row reads stopped at once and the ledger keeps re-firing the STOP. **A parked STOP goes
  out before any START:** both START queue sites re-fire a parked record immediately before
  queueing the START (`flushParkedStopBeforeStart`), because a handler's reconcile does not
  step the ledger and a landed START retires the record — without the flush a warden that came
  back between ticks would get the START alone and the old session would run beside the new
  one. A
  `no_such_session` receipt from the machine
  the STOP was aimed at, or a START landing there (any START, for a broadcast), retires the
  record. While a record is owed against a live session the decider holds every arm
  (`none`, phase `stopping`): the ledger is the only re-sender of an out-of-band robust STOP. Since T-253 the same dispatch
  also addresses a wider target chain, ending in a broadcast to every online warden, so
  "nobody knew which machine to aim at" is no longer a way for the collect to go missing
  either. What is still NOT automatic is escalation beyond re-sending the same STOP: if the
  warden keeps taking the frame and the session survives it, the remaining escalation is the
  owner's hand.
- De-dupe and re-dispatch (MUST NOT re-issue while `last_command==STOP` within
  `stop_retry`; once `stop_retry` elapses and the member is STILL online, MUST re-dispatch
  — at-least-once over the at-most-once band, re-firing being an idempotent warden-side
  no-op) belong to the **producer-dispatched** STOP, i.e. the timed arm below. **Under
  today's production constants that arm is not reached**, so this rule currently governs
  nothing on the offline path; it still governs `desired_state=uninstall` (§4.3) and stays
  contract for the timed arm.

🔴 **`stop_deadline` / `stop_grace` still exist — under the production config they are
UNREACHABLE, not deleted.** The timed wind-down they drive is still written in
`decideDown`; it is entered **only when `SoftOffboardGrace == 0`**, and
`SoftOffboardGraceSecs` is a compile-time constant of 600 s (deliberately not an
owner-facing setting), so production never takes that branch. Tests DO reach it by
injecting zero — the timers below are "all injectable", and there are sub-tests on both
arms — so a grep will find live code and live tests. Read this as **"the clock is off in
production"**, not as "the clock was removed", and not as "that constant is zero".

**desired_state=uninstall** (warden members only; owner-revised 2026-07-11 — the intent is
ONE-SHOT, never a standing order):

- online → dispatch **UNINSTALL** immediately (no grace — it is an explicit owner action),
  with the same `stop_retry` de-dupe/re-dispatch discipline. While the warden stays online
  the intent stays live.
- ¬online → converged AND **consumed**: a warden observed offline while still carrying the
  uninstall intent MUST have `desired_state` folded back to `"offline"` (row kept,
  re-installable) — the offline box IS the uninstall goal state, and a residual intent is a
  standing kill order that would answer every future reconnect (a re-install) with another
  UNINSTALL (the 2026-07 uninstall→re-install loop incident). Consumption is event-driven
  on the warden's SSE disconnect edge, with a cadence-tick roster pass as the
  restart-amnesia backstop (which also self-heals stale intents already in the DB).
- Receipt fast path: a warden `command_result` with `rpc=="uninstall"`, `ok==true` folded
  via telemetry ingest ALSO flips `desired_state` back to `"offline"` (row kept);
  `ok==false` leaves the intent in place for retry while the warden remains online.
- Install-path hygiene: every (re-)install entry point (the boot-command re-fetch, the
  bootstrap-here install) MUST zero a residual uninstall intent BEFORE installing — a fresh
  warden never boots into a leftover kill order.

### 4.4 Timers (defaults are contract; all injectable for tests)

| timer | value | meaning |
|---|---|---|
| cadence | 30 s | tick period |
| `start_timeout` | `WakingTTLSecs` | START unconfirmed → failed spawn |
| `stop_grace` | 120 s | self-stop window before the robust stop — **unreachable today**: the arm that consumes it is guarded by `SoftOffboardGrace == 0` (see §4.3) |
| `stop_retry` | 90 s | STOP/UNINSTALL re-dispatch window (lost-frame recovery) |
| `recycle_grace` | 120 s (owner-settable) | dump-stuck fallback from `refocus_since` — but the wait is **`recycleGraceFor(refocus_op)`, which answers *whether there is a clock at all* as well as how long**, and since T-ed79 both it and the sentence (`offboardKindOf`) read ONE judgement, `winddownKindFor`. 加速停止 has TWO causes since 2026-08-21: `context_high` (the SECOND context threshold) and `accelerated_stop` (the owner pressing the button — the middle rung of 停止 → 加速停止 → 強制停止). Every other cause (`refocus`, `context_notice`, `relocate`, `runtime/model`, `restart_self`, `token_expiry`, and anything unnamed) is a plain **停止**: no clock at all, collected only by the agent's own stopped report or by 強制停止. FINAL is a positive condition, not a fallthrough — that is what stopped an owner verb the owner never put on a clock from carrying one. **The 120 is a DEFAULT, not a constant, since 2026-08-21**: `stop.accelerated_grace_secs` (10..3600) moves it, and it is deliberately ONE key for every clocked cause — the clock, the wire deadline and the sentence all reach it through the same `recycleGraceFor` pair, so an owner cannot end up with a countdown quoted to the agent that differs from the one the tick collects on. It says HOW LONG and never WHO: a soft cause stays uncollected at every value the key accepts |
| `soft_offboard_grace` | 600 s | how long a close-out may say NOTHING before its anchor is treated as residue — **not a deadline, and no longer measured from the anchor**. Neither soft arm escalates any more: 下線 never did (`rc-27d1710174dd`) and 重新聚焦 stopped on 2026-08-19 (`rc-c540367065ad`), so what this value still does is make `decideDown` run **no clock at all** (§4.3) and set the silence `clearStaleStoppingOnOnline` requires before it sweeps (§4.5) — which is what keeps the 強制下線 button on screen for as long as the close-out is still reporting. Compile-time constant (`SoftOffboardGraceSecs`), deliberately not owner-settable |
| `backoff_base` / `backoff_cap` | 5 s / 300 s | exponential start backoff |
| `circuit_threshold` / `circuit_cooldown` | 5 / 120 s | sticky breaker (verified hard failures only) |

### 4.5 Recycle (refocus / context-high auto-handover)

- **Context pressure opens a wind-down at BOTH thresholds, and they are different
  kinds (T-ed79).** `stampContextHighRecycle` stamps `refocus_op = context_notice`
  when the session crosses the FIRST threshold (`ctx.notice_pct`; codex: the notice
  round, 60% through it) — a plain **停止**, no clock, nothing in the sentence about
  time — and `refocus_op = context_high` at the SECOND (`ctx.handover_pct`; codex:
  the compaction threshold) — **加速停止**, on the `recycle_grace` clock. Before this
  the first threshold opened nothing at all: it emitted one SSE band (§6 of
  spec/sse.md, unchanged) and the wind-down began only at the second, so an agent
  that missed that one frame met the final call with no close-out started.
- **The ONE promotion is `context_notice` → `context_high`**, and it **MUST re-stamp
  `refocus_since`**: the deadline is `refocus_since + grace`, so promoting in place
  would quote a deadline already in the past and collect the member on the same tick
  that announced it. The promotion needs no frame of its own — the notice rides every
  write to the member row, and the promotion IS a write. Nothing else is ever
  promoted: an epoch opened by the owner (`refocus` / `relocate` / `runtime/model`)
  or by the agent (`restart_self`) stays a 停止 at any percentage, because turning the
  owner's explicit no-clock stop into a clocked one would take that decision away from
  him where he cannot see it. A member that has already reported stopped is not
  promoted either — it is collected on this tick.

- **Token expiry opens a 停止 an hour before the token dies (T-ed79, owner
  2026-08-21).** `stampTokenExpiryWinddown` runs in the same tick, straight after
  the context pass, and stamps `refocus_op = token_expiry` on any live agent session
  — staff **or outsource worker** — whose agent token is inside its last
  `tokenExpiryLeadSecs`. It is a plain 停止:
  the owner's model for a token renewal is the same as for a refocus or a model
  change — 「就是呼叫軟下線，然後等他 report_stopped 以後再呼叫上線」 — so the
  collection is the agent's own stopped report or 強制停止, exactly as for every
  other soft cause.
  🔴 **The expiry is DERIVED, not stored**: `session_boot_ts + auth.agent_token_ttl`
  (`tokenExpiryOf`). The token is minted at START dispatch and the anchor is
  stamped later, on the SSE first-connect edge, so the derivation is an **upper
  bound** — the trigger fires a little LATE, never before the token exists. It also
  reads the CURRENT TTL setting rather than the one the token was minted with, so
  changing `auth.agent_token_ttl` mid-session moves the estimate for sessions whose
  tokens did not move. Both error terms are deliberate: recording the real `exp`
  would need a durable per-session column, and this cause is soft, so being wrong
  costs a wasted handover rather than a cut-off one.
  🔴 **WHY IT HAS TO EXIST**: every step of the offboard sequence is an MCP call on
  the session's own bearer token, so an expired token does not degrade the close-out
  — it makes the close-out impossible.
  🔴 **The ONE exempt kind is `warden`, and the reason is its CREDENTIAL, not its
  role**: `mintWardenToken` mints on a DIFFERENT clock — `exp = iat + auth.warden_credential_lifetime_secs`
  (§1.6), not `auth.agent_token_ttl`, and anchored on the mint rather than on the session
  boot this derivation uses, so neither input here applies to a warden. (Until §1.6 the
  reason was simpler: a warden credential had no `exp` at all. The reason moved; the
  exemption MUST NOT.) A warden also has its own answer to a credential running out — it
  renews (§1.5) — and files none of the MCP close-out this wind-down asks for.
  `tokenExpiryOf` therefore excludes warden by name (T-170e). It used to
  allow-list `assistant`, which swept outsource in with warden even though a
  worker's token comes from the same `mintAgentToken` with the same
  `auth.agent_token_ttl` — the exemption was wider than the reason written beside it.
  Ordering matters: the context pass runs FIRST, because both passes skip a member
  that already carries `refocus_since` and `canPromoteToAcceleratedStop` only
  promotes a `context_notice` epoch — a token stamp landing first would therefore
  block the second context threshold's 加速停止 on that member entirely.

- A recycle never flips `desired_state` — it stays `online` throughout; the flow is:
  `refocus_since` stamped → member delta fans → the agent-side listener REFETCHES the
  member row and, on a confirmed NEW refocus epoch, surfaces the 〈停止〉 text the
  SERVER PUSHED in that delta (`offboard_notice`) as the handover wake to
  its interactive session, which persists its state and self-reports over MCP
  (`report_stopping` → `report_stopped`; the runtime never auto-reports on the
  session's behalf) → robust STOP once the agent reports stopped
  (the first stopped report of a refocus-marked, still-desired-online member fires
  the kill event-driven, not on the next tick) OR `recycleGraceFor(refocus_op)` elapses
  (the dead-session fallback — an unresponsive session that never reports is force-stopped
  by the server; the agent side needs no timeout of its own. **The wait is not one number**:
  `stop.accelerated_grace_secs` (default 120 s) for the TWO 加速停止 causes —
  `context_high` (the second context threshold) and `accelerated_stop` (the owner's
  press) — and **no fallback at all** for every other cause,
  which waits indefinitely for the stopped report or the owner's 加速停止 / 強制停止 — see
  the `recycle_grace` row in §4.4) → the SSE drop makes
  ¬online → the next tick's plain START respawns.
- **The wake text is the document, not client copy**: the SERVER composes the
  sentence, folds the 〈停止〉 document into it and PUSHES both in the member delta
  (`offboard_notice`), so an owner editing 〈停止〉 changes what the next collected
  session is told with no client release.
  🔴 This REPLACES the pull model this section used to specify, and with it the
  argument for pull ("a pushed payload would fail silently on a flaky link and be
  indistinguishable from an empty document") — the owner ruled 「改回真的推播」
  (T-a9d6). What that argument was pointing at survives as the client's fallback:
  a frame that arrives WITHOUT the notice cannot be repaired from the client side,
  so the agent still prints a one-line notice that it is being collected and names
  `get_offboard` as the way to fetch the checklist itself. One wake per refocus epoch,
  failed read included.
- **Auto-stamp**: before deciding, the tick MUST stamp `refocus_since` on any candidate
  whose actionable context pct (same stale/boot-storm guards as the SSE band —
  spec/sse.md §6) is in the HANDOVER band, only when the member is online and not already
  recycling. This replaces any SSE handover emit.
- **Completion is the replacement's `report_waking`, nothing earlier** (owner ruling
  rc-10cc6f9b2572): the epoch's anchors are cleared there (`clearWindDownRowOnWake`), never by
  the tick on `¬online` and never on the replacement's SSE connect — a session whose listener
  is up has not yet shown it can take over, and the cockpit keeps showing the change as
  unfinished until it has. What keeps the replacement from being treated as the session the
  epoch was for is its credential (spec/sse.md §5.3): while the stream holding the member
  online was opened on a credential issued after `refocus_since`, the member's own `member`
  frames are withheld (so the predecessor's 〈停止〉 does not wake it), and the recycle arm
  does not collect it for `WakingTTLSecs` (120 s) from that credential's `iat`. A replacement
  still not reporting waking past that window is collected and respawned as any other.
  The predecessor's `stopped_since` latch stays on the row with its hand-off, and it is read
  by the same rule: a latch older than the live (or reporting, or connecting) credential
  collects only an epoch that is also older (`stopLatchCollectsRowEpoch`). So a stop, 加速停止
  or hand-off pressed on the replacement runs on its own report or clock, the replacement's
  own `report_stopped` is collected rather than answered `already_reported`, and its listener
  is re-admitted by the SSE stop gate while it works that stop. Once the replacement's session is
  gone, that stop is collected like any other (`stopLatchCollectsStop`: a latch older than
  `stopping_since` does not collect the stop, so the session-gone collect writes the
  replacement's own latch), after which the gate refuses its credential again. An owner verb that changes
  what a start is built from (model / runtime / effort / machine) on a replacement whose
  predecessor's hand-off is collected restarts it at once, as the recycle arm used to on its
  first tick; workers already restart at once on that plan. That stop retires the START the
  replacement booted on (as 取消喚醒 does), and a replacement seen connected has its START
  recorded as landed, so the next start is dispatched at the next tick rather than after the
  start window, and no wake_timeout is stamped for a session that did come up.
- **Stale-stopping clear**: a desired-online member OBSERVED online while carrying
  `stopping_since > 0` MUST have the anchor cleared (survived-stop / reconnect path)
  — but ONLY once it has been SILENT for `soft_offboard_grace`, where silence means
  the later of `stopping_since` and the member's own last context report (the gauge's
  `ts`) is that far in the past. 🔴 The clock is the member's silence, NOT the anchor's
  age: a close-out is told to collect its sub-agents first, and that routinely runs
  longer than the window, so dating the sweep from the anchor erased the owner's only
  signal while the member was still working (T-2123 bought one window of grace; T-7723
  changed the clock). A member with NO gauge record has said nothing the server can
  date — the store is in-memory and a station re-exec blanks it fleet-wide — so that
  case falls back to the anchor's age rather than reading the amnesia as silence.
  ⚠️ The report is NOT a heartbeat: it is throttled to at most one burst per
  `soft_offboard_grace`-independent 30 s window, and it is driven by the agent's
  activity (Claude wires it to the statusLine redraw, codex to a tokenUsage-updated
  event). So this discriminator sees a member that is still producing activity and
  does NOT see one blocked inside a single long call — a close-out that spends the
  whole window waiting on one sub-agent is still swept. Strict improvement, not a
  complete fix.
  ⚠️ Do NOT read that as "no clock-driven signal exists". One does, for codex only:
  the session runs a 30 s identityHeartbeat whose report is stamped into a
  DIFFERENT store (telemetry, not the gauge) and keeps ticking through a long tool
  call. Reading it here is a behaviour change with its own trade-offs and is not
  part of this rule; the point is that the gap above has a known candidate.
  Two deliberate consequences, both owner-facing: a member that reports stopping
  and then resumes ordinary work reads `stopping` for the rest of that session,
  and while it reads `stopping` the cockpit offers 強制下線 rather than the
  ordinary graceful 下線. `report_stopped` and any reboot clear the anchor, and
  so does `activate` — but the non-destructive route to it is the chat's 就地喚醒
  row, NOT the detail panel's Spawn, which for a `stopping` member opens the
  settings dialog and never sends activate.
- 🔴 **These passes reach an OUTSOURCE WORKER through a projection, not through the
  reconcile roster (T-170e).** No worker row reaches the reconcile tick's decide
  pass — until T-14 項目 6 because `ListMembers` was `kind != 'outsource'`, and since
  then because `runReconcileTick` drops every row `lifecycleTickDriverFor` sends to
  the other half — so a worker is never offered to any of them; `runOutsourceTick` calls `runWorkerLifecyclePasses`
  (`lifecycle_roster.go`), which projects its ACTIVE, not-held-down workers with
  `memberFromWorker` and folds the four wind-down fields back onto the worker rows.
  Until T-170e only the context pass was projected, so a worker had no token-expiry
  lead (its session simply died mid-task with no close-out) and no survived-stop
  sweep (a `stopping_since` left by a stop it survived read 停止中 in the cockpit for
  the life of the session).
- 🔴 **WHICH passes run, and in what order, is now ONE list: `lifecycleRosterPasses`
  (`lifecycle_roster.go`), read by `runReconcileTick` and `runWorkerLifecyclePasses`
  alike (T-170e stage 3).** There is no second call list to keep in step. Each pass
  declares its own `AppliesTo`, so a formality added to the list reaches BOTH sides
  by construction and one that must not has to write the restriction down where a
  reader — and `lifecycle_roster_parity_t170e_test.go` — sees it by name. Exactly
  one pass is restricted today: `uninstall_intent_consume` applies to wardens only. A wind-down
  rule that goes ON this list and is then
  quietly narrowed to one side fails by name in that test.
  - 🔴 **KNOWN GAP — `LIFECYCLE-LIST-IS-OPT-IN-T170E`.** An earlier draft of this
    bullet claimed "a wind-down rule that is not on this list does not apply to
    anybody, however member-shaped its code looks." That is a **claim, not a
    mechanism**, and it is corrected here rather than deleted because it was the
    stronger-sounding half. Measured: a new pre-decide roster loop written the old
    way — inline in `runReconcileTick`, staff roster only, never entered into
    `lifecycleRosterPasses` — is caught by **nothing**. The list guards narrowing a
    listed formality; it does not force a formality onto the list. Both historical
    failures (token-expiry lead, survived-stop sweep) had the second shape, not the
    first. Closing it needs an AST-level guard over both producers plus an explicit
    exclusion list — T-170e stage 5, deliberately out of stage 3's scope.
  - 🟡 **NARROWED BY T-170e stage 5, STILL OPEN — `lifecycle_identity_behavior_test.go`.**
    `TestTickProducersHaveNoUndeclaredRosterLoop` walks `runReconcileTick` and
    `runOutsourceTick` with `go/parser` and requires every iteration in them to be
    accounted for by name AND by count in `lifecycleProducerLoopRulings`. Re-measured
    on the mutant above: it now fails, naming the producer and the loop, and it does
    so **without any kind expression to find** — which is the whole point, since
    neither historical failure had one. Its sibling
    `TestIdentityGatesAreEachOnTheRecord` is the other half: every `Kind` comparison,
    kind switch, kind-seam call and member-kind struct stamp in the package's
    production sources must carry a written reason.
    - **What is now caught:** the loop written INLINE IN A PRODUCER'S OWN BODY.
      That is the spelling the mutant above has, and the spelling both historical
      failures had.
    - 🔴 **What is still caught by nothing: the same loop one call frame down.**
      Measured 2026-08-27: lift that staff-only loop verbatim into a new method
      and call it from `runReconcileTick` — every test in the package stays green.
      Gate (1) sees no kind expression; gate (2) sees a CALL, not a loop, in the
      producer body. Putting the loop inside `runLifecycleRosterPasses`' own body
      is green for the same reason. Nothing in the tree guards this today, and no
      work is scheduled on it — it is written down so the next person measures
      rather than assumes.
    - Two further scope limits, stated in that file's header: the scan is
      **`server/ocserverd` only**, and neither gate can tell a true reason from a
      fluent false one. The second is not hypothetical — a shipped ledger reason
      was already found describing the wrong mechanism, twice.
- 🔴 **The ENTRY filter is one function too: `lifecyclePolicyFor(m).ShouldExist()`.**
  It carries the owner's ruling 「正職會不會有 instance 存活取決於 人物設定有沒有這個角色，外包則是取決於
  task 還是不是未完成狀態。其餘的部分應該要統一才對」 with no 正職/外包 branch: it reads
  `roster_status` for both, and a worker's row goes `removed` when it is released. A worker
  that has not reported waking yet passes the door like any other, so the context and
  token-expiry hand-offs reach it under the staff conditions. It replaced four hand-copies
  (`runReconcileTick`, `reconcileMemberNow`, `runOutsourceTick`'s projection filter,
  and the copy inside the test helper `workerTickPass`).
- 🔴 **The 停止 → 加速停止 → 強制停止 ladder binds the WORKER side too, and it binds
  it at every stamp site — there are FIVE, not one.** `armRefocusEpoch` is the one
  way an epoch is OPENED (the fifth row below only PROMOTES one that is already
  open, which is why it survives that word); before T-170e three worker sites
  hand-wrote the same four anchors instead, so none of them carried the ladder check
  and each was the same bug wearing a different button. Those three now stamp through
  `armRefocusEpoch` on a `memberFromWorker` projection, folding back only the four
  fields it mutates. **Enumerate this table before adding a stamp site — the T-170e
  bug WAS three sites nobody had enumerated:**
  | site | verb | on a ladder refusal |
  | --- | --- | --- |
  | `openOwnerOpHandover` (`worker_spawn.go`) | 改機器 / 換 model | the change is SAVED, the stage does not move; the existing wind-down keeps its own deadline and owns the move |
  | `applyRefocusVerb` (`member_ownerop_winddown.go`), called by both `HandleRefocusOutsourceWorker…` and `HandleRefocusMember` | 重新聚焦 | **409** — the owner pressed a button, so he gets an answer; one rule for staff and workers, and the sentence (`refocusLadderRefusalMsg`) differs in exactly one noun, `this worker` vs `this member` |
  | `workerRestartSelf` (`worker_spawn.go`) | `restart_self` | **409** — the refusal is written by `HandleRestartSelfApiSelfRefocusPost` itself, VERBATIM the sentence its own staff arm writes further down in the same function (`m.Kind == KindOutsource` arm vs the fall-through `armRefocusEpoch` arm); the two arms are one rule |
  | `accelerateMemberStop` (`member_stop.go`), called by `accelerateStopMember` for both populations | 加速停止 | n/a — it ADVANCES the ladder, and it deliberately does not zero the anchors |
  | `stampContextHighRecycle` promotion arm (`reconcile.go`, the `if promoting` branch) | none — the reconcile tick's own context pass, projected onto workers by `runWorkerLifecyclePasses` (`lifecycle_roster.go`), which `runOutsourceTick` calls | n/a — it also ADVANCES, and only forwards: `canPromoteToAcceleratedStop` lets it move `context_notice` → `context_high` and nothing else. It hand-writes `refocus_since` / `refocus_op` INSTEAD of calling `armRefocusEpoch` on purpose — that helper zeroes the wind-down anchors, and here they belong to a close-out already in flight (see the `armRefocusEpoch is deliberately NOT used` note directly above that assignment) |
  ⚠️ **`喚醒` (restart) HAS TWO ARMS, and only one of them can reach this table.**
  Owner ruling 2026-09-06 (`rc-1f591528a6d0` 圈 [0]): 「收斂成『正在跑就不動它』；真的要
  強制重來再另外給一個動作」. `HandleRestartOutsourceWorkerApiOutsourceWorkersIdRestartPost`
  (`api_outsource.go`) splits on `s.hub.IsOnline(id)`:
  | arm | what it does | reaches the ladder? |
  | --- | --- | --- |
  | **session STILL RUNNING** | records the intent (`desired_state=online`), clears `stopping_since` + `waking_since`, stamps a `session_alive` receipt, dispatches **nothing** and kills **nothing**. `refocus_since` / `refocus_op` / `stopped_since` are left **bit-for-bit alone** — they date the epoch of the session that is still up, and clearing them would silently cancel a 加速停止 or 換手 in flight, on a 200, from the one verb the owner pressed in order to leave the worker alone. `respawnWorkerForOwnerOp` is not called at all. | **no** — nothing is displaced, so there is nothing for the ladder to rule on |
  | **session NOT running** | unchanged clean sheet: clears all four anchors, then hands over through `respawnWorkerForOwnerOp` (stop any remembered session, then one pass of the shared FSM — the worker is not online, so its START can go out in this same call). The anchors all date the session being replaced; carrying them into the successor is what makes the next 改機器 / 換 model read them as 「this epoch's wind-down is already collected」. (`forced_stop_at` is deliberately KEPT, per the staff activate's rule.) | **no** — `ownerOpHandoverPlanFor` answers wind-down only for an online session, and on this arm the worker is by definition not online, so the ladder arm in `respawnWorkerForOwnerOp` is unreachable from here |

  🔴 **THIS PARAGRAPH USED TO SAY THE OPPOSITE, and the sentence it leaned on was
  `ownerOpDisplacesTheSession(restart) == true`.** That predicate has been
  DELETED (`fa5d7e72`): once 喚醒 stopped displacing a live session, its only
  call site (`!ownerOpDisplacesTheSession(op) && s.workerHasStateToFlush(w)`)
  had a second operand that was already false on every path 喚醒 can take, so
  the guard could not change any answer — measured by flipping it to
  `return false` and finding the `Restart|OwnerOp|VerbPopulation|WindDownKind`
  family still green. A guard whose removal changes nothing is not a guard.

  ⚠️ **WHAT THIS COST, stated plainly:** there is no longer a ONE-PRESS way to
  end a wedged session. 強制停止 (`forceStopMember`) still kills with no liveness
  gate, so the escape hatch survives as two presses — 強制停止, then 喚醒. The
  one-press 「強制重來」 the owner named is a SEPARATE action he deferred; it does
  not exist anywhere in this repo.

  🔴 **THE RESCUE PATH IS NOT THE KILL ANY MORE — it is the reconcile tick.**
  A worker mid-停止 (presence `stopping`: `desired_state=offline`, session still
  up) is exactly where the cockpit offers 喚醒 (`WorkerDetailPanel.tsx`,
  `wakeMode = noLiveSession || stoppingNow`). It used to come back because the
  press killed it and spawned the replacement in the same breath. It now comes
  back the long way, and every step is load-bearing: the press flips
  `desired_state` to online and clears `stopping_since` → the agent finishes its
  close-out and files `report_stopped`, whose first report is always collected:
  `desired_state` is online, so the handover funnel stops the session on the
  spot and starts nothing → the next `runOutsourceTick`
  sees an online intent with no session and dispatches a plain `start`. Pinned
  end to end by `TestWakeOnAStoppingWorkerBringsItBackAfterTheCloseOut`
  (`worker_wake_on_stopping_revives_t65_test.go`), because if any one of those
  steps regresses the owner presses 喚醒, is answered 200, and the worker simply
  never comes back — with nothing red and nothing on screen saying so.

### 4.6 Dispatch discipline

- Dispatch is **fire-and-forget**: acceptance ≠ outcome; results return asynchronously via
  presence. Correlation is zero-field — no command id exists; the
  server re-derives everything from observed presence each tick. **`update` is the one verb
  this does not cover**: nothing re-derives "the owner asked this machine to upgrade", so it
  is re-enqueued on a failed write and mirrored durably across a restart (spec/sse.md §7,
  which is normative for that verb).
- **Target-reachability gate**: a command MUST NOT be enqueued for a target warden that is
  not online (no live SSE downstream to drain it) — the dispatch fails closed
  (`accepted=false`), state does not advance, and the tick re-decides when the warden
  connects (no phantom START / ghost STOP).
- Queue-key resolution: a command for member M is enqueued under the member id of the
  ACTIVE warden on M's `desired_machine_id` (the machine id IS the warden's own member id);
  a warden target addresses itself.
- Placement MUST filter for an online machine whose latest telemetry reports the selected
  runtime. For Codex that means `installed == true` and `logged_in != false`; Claude needs
  only a `claude` entry (or no capability map at all) and is not gated on its values. **There is NO automatic placement:**
  an explicit machine that is offline, inactive, or lacks that readiness makes the dispatch
  STALL, and no other machine is substituted. A member with no machine selected is likewise
  not placed anywhere. This follows the owner's 2026-07-25 ruling that removed automatic
  placement: a pin is an instruction, not a hint, and booting somewhere nobody chose is the
  mis-placement that ruling removed. Outsource workers add ONE softer tier — the machine the
  worker's last confirmed session ran on is a preference that may be fallen through — but
  every tier it falls through to is still an owner-authored source
  (`resolveStickyWorkerPlacement`).
- **Owner-visible refusal, and the asymmetry in it**: a WORKER stalls with a stamped reason
  in all three cases (`resolveWorkerPlacement` → `stampWorkerPlacementBlocked`). A MEMBER
  stamps its row (`stampMemberPlacementBlocked`) only when no machine is selected or the pin
  is not an active machine; a pin that is merely OFFLINE, or that lacks the runtime, stalls
  with a server log line and an unlanded-dispatch flag but writes NO row receipt today. A
  rewrite MUST NOT read this as "the reason is always on the row". Nor is the no-receipt set
  closed at those two: an unbuildable START payload (no persona/token) fails closed with a
  log line only.
  A placement stall arms no backoff of its own — it keeps the prior reconcile state, and the
  cadence re-decides every candidate every tick. It is NOT, however, a promise that the next
  tick after the obstruction clears will dispatch: a member that previously timed out a
  LANDED start is still subject to the §4.3 backoff / circuit-open gate — and to the
  zombie-confirm arm (`decideUp`; not specified in §4.3 today): once a landed START has
  bounced off the warden's clobber guard, the tick dispatches NOTHING while the member has
  been continuously offline for less than `2 × waking TTL`, and once that window lapses it
  answers with a STOP — not a START — to reap the squatting session. The window is anchored
  on continuous-offline time, so a reconnect inside it resets the wait; withholding is the
  point, because a presence-deaf zombie and a session mid-reconnect are indistinguishable at
  that instant. For an outsource worker that STOP also benches the machine (the pinned placement
  answers `machine_unavailable`) until that machine's own `ok=true` stop receipt arrives; the
  next tick after it then STARTs on the same machine (subject to the backoff above); a second takeover within one
  cooldown of a lifted one keeps its bench for the full cooldown. A failed stop, or a receipt from any other
  machine, leaves the bench to run out.

## 5. Installer / binary surface (one line — OpenAPI covers it)

`GET /install.sh?token=<jwt>` templates the request base URL + token into a `text/plain`
bootstrap script (PUBLIC — the token authorizes the eventual install, not the fetch), and
the script pulls the warden binary from the PUBLIC `GET /api/warden/binary`. The `?code=`
variant first maps `uname` to the `os`/`arch` the binary routes take (an unmapped machine
stops there), then probes that platform's binary route (HEAD) BEFORE redeeming the one-time
claim code — a server that carries no warden for that platform (404) or cannot serve the
binary at all (503) exits with a plain-language error and the single-use code survives for
a retry. The legacy `?token=` variant names no platform, so it gets the server's own. The
binary routes (`/api/warden/binary`, `/api/agent/binary`) and the MCP catalog serve the
release-built assets embedded in the server binary, one build per supported platform;
CWD files never shadow those bytes. The two binary routes answer `no-store`. `GET /api/binaries/signature` (PUBLIC, `no-store`, reachable
directly while enforce mode is on) answers the signed list of those programs' sha256 embedded beside
them, byte for byte, or 404 when the server was built without one; an official warden takes no program
that list does not cover. This keeps a repo-less single-file
deploy self-contained. `GET /install-machine.sh` (PUBLIC, and reachable directly while enforce
mode is on, unlike `install.sh`) is the script the encrypted-channel install command pipes into `sh`.
The server templates its own address and namespace into it, and MUST refuse a Host that is not safe
inside shell source; station key fingerprint and join code are its parameters. It carries the
SHA-256 of every warden binary it may run, and a truncated copy MUST run nothing. Nothing checks
the script itself: a relay can replace it during an install. Shapes and status codes are in
`spec/openapi.json`; no hidden behaviour beyond the string templating.

## Appendix A — in-memory state covered by this document

| # | item | section |
|---|---|---|
| 3 | context gauge | §3 |
| 5 | warden telemetry + banked-cost edge | §3 (edge mechanics: spec/sse.md §5.2) |
| 6 | warden-command FIFO loss/re-send semantics (in-memory except the durable `update` mirror) | §4.6, §3 (queue: spec/sse.md §7) |
| 7 | reconcile producer bookkeeping | §3, §4 |

## Appendix B — doc↔code discrepancies found at freeze (code wins; spec follows code)

> **Scope of "code wins": this appendix is a RECORD of how these specific
> discrepancies were adjudicated AT THE M1 FREEZE — it is not a standing rule that
> code beats docs whenever the two disagree.** Each item below was decided once,
> at freeze, and the decision is frozen with the spec; do not re-derive it. For a
> discrepancy found *now*, the standing rule applies instead: stop and ask the
> owner (`seeds/system_interaction.md` §1, "When sources conflict"), because the reason code "won" here
> was a freeze-time judgement about a shipped wire, not evidence that code is the
> more trustworthy authority in general.

1. **`--no-reconcile` did not exist AT FREEZE.** The migration plan (Phase 4 §2) requires a
   reconcile kill-switch for shadow deployment; the implementation at freeze was
   unconditionally always-on. This spec froze the always-on
   behaviour; the kill-switch remained a REQUIRED feature of any shadow-mode deployment of a
   second implementation (a shadow without it would spawn real agents), but it is a
   deployment-mode flag, not part of the frozen production contract.
   **Since then it has been implemented** — `--no-reconcile` is a serve flag today
   (`server/ocserverd/main.go` `parseServeFlags`, mounted in `server.go`), and §4.1
   describes what it gates. Note the shadow-deployment requirement this entry states is
   NOT met by that one flag alone — see §4.1 for the two holes it leaves open (the restore
   path, and outsource workers). This entry stays as the
   record of the freeze-time adjudication — read the first paragraph as history and the
   **Since then** note as the pointer to where the current behaviour is specified (§4.1).
2. **state-model.md 原則 3 (handshake machine-claim mismatch → wind-down) is not
   implemented.** state-model.md itself flags this ("code 尚未做到"); no wind-down/suicide
   path exists in the SSE connection handling at freeze. The frozen contract is the code:
   uniqueness is enforced only by the dual-SSE single-session rule (takeover + anti-flap
   throttle, spec/sse.md §5.1), not by desired-machine comparison.
3. **Stale internal docs** (behaviour already landed despite "待審/placeholder/stub"
   wording in the frozen implementation's internal comments): the warden-command drain band
   IS live ("nothing drains this queue" was stale); the producer DOES bind dispatch to a
   real warden ("PLACEHOLDER… does NOT bind to a real warden" was stale); `/api/events` and
   `/api/mcp` were listed as "stub (build order B)" — both are real.
