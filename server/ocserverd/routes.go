package main

import (
	"net/http"

	"shared"
)

const (
	authPublic = "public"
	authGated  = "gated"
)

type RouteSpec struct {
	Method string
	Path   string

	Handler http.HandlerFunc

	Auth string
	// Requires is the MINIMUM principal class this route admits (ladder
	// machine < agent < admin_agent < owner).
	Requires principalClass
	// MCPExclude keeps the route off the MCP tool surface and out of the
	// catalog hash. It is a discoverability fact, NOT authz: the route stays
	// callable over REST by anyone who clears Requires.
	MCPExclude bool
	// MCPTool is the operation's x-mcp.name; empty when MCPExclude.
	MCPTool string
	// ShareSig admits a ?sig= share credential (sharesig.go) as a third auth
	// path on THIS row only (precedence: Authorization header → ?token= →
	// ?sig=), and IS the verifier. nil = this row never consults sigs.
	ShareSig shareSigVerifier
	// RosterRefusalInHandler: requireAuth lets a roster-removed staff/outsource
	// caller through and the handler refuses it. /api/events only: its stop gate
	// answers 409, the one refusal an ocagent listener of ANY version exits on — a
	// 401 there keeps an old listener, and the session it serves, retrying forever.
	RosterRefusalInHandler bool
}

// A shareSigVerifier's subject is everything the response depends on, so a
// recipient cannot swap an address or relabel a column and still hold a
// minted signature. It takes the whole signing-key RING: a sig names no key,
// so it verifies under any key still in the ring and dies with the key that
// made it (sharesig.go).
type shareSigVerifier func(keys *keyring, r *http.Request, sig string) bool

func verifyAttachmentShareSig(keys *keyring, r *http.Request, sig string) bool {
	return verifyShareSigAnyKey(keys, r.PathValue("attachment_id"), sig)
}

// Read RAW, never trimmed: a padded address is a different address.
func verifyDiffShareSig(keys *keyring, r *http.Request, sig string) bool {
	q := r.URL.Query()
	return verifyDiffSigAnyKey(keys,
		q.Get(shared.DiffParamBefore), q.Get(shared.DiffParamAfter),
		q.Get(shared.DiffParamLabelBefore), q.Get(shared.DiffParamLabelAfter), sig)
}

// routeOp is what spec/openapi.json says about a route; routes_gen.go fills it.
type routeOp struct {
	Method     string
	Path       string
	Handler    http.HandlerFunc
	MCPExclude bool
	MCPTool    string
}

// routeAuth is what the spec does not say. Public and Gated are its only
// constructors, so an auth entry cannot be written without an auth label.
type routeAuth struct {
	auth                   string
	requires               principalClass
	shareSig               shareSigVerifier
	rosterRefusalInHandler bool
}

func Public() routeAuth { return routeAuth{auth: authPublic, requires: requiresPublic} }

func Gated(c principalClass) routeAuth { return routeAuth{auth: authGated, requires: c} }

func (a routeAuth) withShareSig(v shareSigVerifier) routeAuth {
	a.shareSig = v
	return a
}

func (a routeAuth) withRosterRefusalInHandler() routeAuth {
	a.rosterRefusalInHandler = true
	return a
}

func (a routeAuth) route(op routeOp) RouteSpec {
	return RouteSpec{
		Method: op.Method, Path: op.Path, Handler: op.Handler,
		Auth: a.auth, Requires: a.requires,
		MCPExclude: op.MCPExclude, MCPTool: op.MCPTool, ShareSig: a.shareSig,
		RosterRefusalInHandler: a.rosterRefusalInHandler,
	}
}

func routeSpecs(w *ServerInterfaceWrapper) []RouteSpec {
	return generatedRouteSpecs(w, routeAuths{})
}

// routeAuths holds one auth entry per spec operation, named after its
// operationId. bin/gen-routes generates the routeAuthTable interface this type
// must satisfy: an operation without an entry here does not compile, and an
// entry whose operation left the spec fails the generator.
type routeAuths struct{}

func (routeAuths) HealthApiHealthGet() routeAuth { return Public() }

// On the MCP surface as get_version by owner ruling
// rc-2089ff8e34bf: every member settles "has my change shipped?"
// against the running git_sha. Deliberately not merged with
// check_release (a different question with a different data
// source).
func (routeAuths) VersionApiVersionGet() routeAuth   { return Public() }
func (routeAuths) HealthHealthGet() routeAuth        { return Public() }
func (routeAuths) ProbeVersionVersionGet() routeAuth { return Public() }
func (routeAuths) LoginApiLoginPost() routeAuth      { return Public() }

// Owner ruling T-6020: stays owner-only — issuing an identity is
// self-escalation.
func (routeAuths) MintApiMintPost() routeAuth            { return Gated(principalOwner) }
func (routeAuths) AuthStatusApiAuthStatusGet() routeAuth { return Public() }

// Public: the one-shot claim token IS the gate (lifecycle.md
// §1.3).
func (routeAuths) ActivateApiAuthActivatePost() routeAuth { return Public() }

// Public: the code minted on the station host IS the gate.
func (routeAuths) RedeemLoginLinkApiAuthLoginLinkPost() routeAuth { return Public() }

// Owner ruling T-6020: stays owner-only — the owner's PERSONAL
// account credential.
func (routeAuths) ChangePasswordApiAuthChangePasswordPost() routeAuth { return Gated(principalOwner) }

// Owner second factor: principalOwner + MCPExclude — these decide how
// the OWNER authenticates, and an admin_agent reaching them could
// weaken the credential that governs it.
func (routeAuths) MfaStateApiAuthMfaGet() routeAuth             { return Gated(principalOwner) }
func (routeAuths) MfaOfferApiAuthMfaOfferPost() routeAuth       { return Gated(principalOwner) }
func (routeAuths) MfaEnrollApiAuthMfaEnrollPost() routeAuth     { return Gated(principalOwner) }
func (routeAuths) MfaActivateApiAuthMfaActivatePost() routeAuth { return Gated(principalOwner) }

// Signing-key ring: principalOwner + MCPExclude — the ring
// authenticates every caller; an admin_agent reaching it could rotate
// the key that governs it, or remove the key its own credential is
// signed under.
func (routeAuths) SigningKeysApiAuthSigningKeysGet() routeAuth { return Gated(principalOwner) }
func (routeAuths) SigningKeyRotateApiAuthSigningKeysRotatePost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) SigningKeyRemoveApiAuthSigningKeysKeyIdRemovePost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) MfaDisableApiAuthMfaDisablePost() routeAuth { return Gated(principalOwner) }

// Owner passkeys: principalOwner + MCPExclude for the same reason as
// the second factor above.
func (routeAuths) ListPasskeysApiAuthPasskeysGet() routeAuth { return Gated(principalOwner) }
func (routeAuths) BeginPasskeyRegistrationApiAuthPasskeysRegisterBeginPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) FinishPasskeyRegistrationApiAuthPasskeysRegisterFinishPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) DeletePasskeyApiAuthPasskeysPasskeyIdDelete() routeAuth {
	return Gated(principalOwner)
}

// Public: the passkey assertion at finish IS the gate.
func (routeAuths) BeginPasskeyLoginApiAuthPasskeyLoginBeginPost() routeAuth   { return Public() }
func (routeAuths) FinishPasskeyLoginApiAuthPasskeyLoginFinishPost() routeAuth { return Public() }
func (routeAuths) GetSettingsApiSettingsGet() routeAuth                       { return Gated(principalAdminAgent) }
func (routeAuths) UpdateSettingsApiSettingsPatch() routeAuth                  { return Gated(principalAdminAgent) }

// Owner ruling T-6020: stays owner-only — browser Web Push is the
// owner's personal device.
func (routeAuths) GetPushPublicKeyApiPushPublicKeyGet() routeAuth { return Gated(principalOwner) }

// Same T-6020 ruling.
func (routeAuths) CreatePushSubscriptionApiPushSubscriptionPost() routeAuth {
	return Gated(principalOwner)
}

// Same T-6020 ruling.
func (routeAuths) DeletePushSubscriptionApiPushSubscriptionDelete() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) CheckReleaseApiReleaseCheckGet() routeAuth { return Gated(principalAdminAgent) }

// The floor must stay equal to PUT /api/themes/{theme_id}'s: a
// caller who could fetch but not store would only ever reach a
// dead end.
func (routeAuths) FetchThemeApiThemeFetchPost() routeAuth { return Gated(principalAdminAgent) }
func (routeAuths) UpgradeApiUpdateUpgradePost() routeAuth { return Gated(principalAdminAgent) }
func (routeAuths) EventsApiEventsGet() routeAuth {
	return Gated(principalMachine).withRosterRefusalInHandler()
}
func (routeAuths) McpApiMcpPost() routeAuth                  { return Gated(principalMachine) }
func (routeAuths) ListMembersApiMembersGet() routeAuth       { return Gated(principalMachine) }
func (routeAuths) HireMemberApiMembersPost() routeAuth       { return Gated(principalMachine) }
func (routeAuths) GetMemberApiMembersMemberIdGet() routeAuth { return Gated(principalMachine) }

// Owner ruling T-5336: update_member stays at the machine floor
// (roster members trust each other; an edit is reversible). The
// asymmetry with dismiss_member's admin_agent floor is accepted, not
// an oversight. Raising this row needs a fresh owner ruling.
func (routeAuths) UpdateMemberApiMembersMemberIdPatch() routeAuth { return Gated(principalMachine) }

// Owner ruling T-c826: owner-only and off the MCP surface — a
// personal avatar is owner-managed member identity.
func (routeAuths) PutMemberAvatarApiMembersMemberIdAvatarPut() routeAuth {
	return Gated(principalOwner)
}

// Same T-c826 ruling as PUT.
func (routeAuths) DeleteMemberAvatarApiMembersMemberIdAvatarDelete() routeAuth {
	return Gated(principalOwner)
}

// Owner ruling: the owner's own identity; no agent, admin
// included, may set or remove it, and it is off the MCP surface.
func (routeAuths) PutOwnerAvatarApiOwnerAvatarPut() routeAuth       { return Gated(principalOwner) }
func (routeAuths) DeleteOwnerAvatarApiOwnerAvatarDelete() routeAuth { return Gated(principalOwner) }
func (routeAuths) ActivateMemberApiMembersMemberIdActivatePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) RelocateMemberApiMembersMemberIdRelocatePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) DeactivateMemberApiMembersMemberIdDeactivatePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ForceStopMemberApiMembersMemberIdForceStopPost() routeAuth {
	return Gated(principalAdminAgent)
}

// Owner ruling rc-7dea0deefa63: principalOwner and MCP-excluded,
// unlike its admin_agent neighbours — it irreversibly destroys
// the owner's own spend record.
func (routeAuths) ResetCostApiMembersMemberIdCostResetPost() routeAuth { return Gated(principalOwner) }

// Same owner-only ruling as the per-actor row above. Owner ruling
// rc-5c5d7c7c6dcd: it touches NO actor — it writes the account
// accumulator and nothing else. The account key rides in the
// BODY, not the path: it contains '/' and '@', and an encoded
// slash a proxy decodes would silently retarget an irreversible
// call.
func (routeAuths) ResetAccountCostApiAccountsCostResetPost() routeAuth { return Gated(principalOwner) }
func (routeAuths) ReportWakingApiSelfWakingPost() routeAuth            { return Gated(principalMachine) }
func (routeAuths) ReportStoppingApiSelfStoppingPost() routeAuth        { return Gated(principalMachine) }
func (routeAuths) ReportStoppedApiSelfStoppedPost() routeAuth          { return Gated(principalMachine) }
func (routeAuths) RestartSelfApiSelfRefocusPost() routeAuth            { return Gated(principalMachine) }
func (routeAuths) RefocusMemberApiMembersMemberIdRefocusPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) DismissMemberApiMembersMemberIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}

// Owner ruling T-5336: all four webhook verbs at admin_agent, reads
// included — every response carries WebhookEndpointDTO's PLAINTEXT
// token, the whole credential of the public /in inlet.
func (routeAuths) ListWebhooksApiMembersMemberIdWebhooksGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) CreateWebhookApiMembersMemberIdWebhooksPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) UpdateWebhookApiMembersMemberIdWebhooksEndpointIdPatch() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) DeleteWebhookApiMembersMemberIdWebhooksEndpointIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ListWebhookRequestsApiMembersMemberIdWebhooksEndpointIdRequestsGet() routeAuth {
	return Gated(principalAdminAgent)
}

// On the MCP surface by owner ruling (2026-08-19), unlike the webhook
// rows: a scheduled message exists to WAKE an AI member, so the admin
// assistant must be able to set one up. The floor stays
// principalAdminAgent.
func (routeAuths) ListScheduledMessagesApiMembersMemberIdScheduledMessagesGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) CreateScheduledMessageApiMembersMemberIdScheduledMessagesPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) UpdateScheduledMessageApiMembersMemberIdScheduledMessagesScheduleIdPatch() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) DeleteScheduledMessageApiMembersMemberIdScheduledMessagesScheduleIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}

// Every member may reach these; the handlers narrow a member to its own
// reminders and those of tasks it executes.
func (routeAuths) ListRemindersApiRemindersGet() routeAuth { return Gated(principalAgent) }
func (routeAuths) CreateReminderApiRemindersPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) UpdateReminderApiRemindersReminderIdPatch() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) DeleteReminderApiRemindersReminderIdDelete() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) GetMemberResumeSummaryApiMembersMemberIdResumeSummaryGet() routeAuth {
	return Gated(principalAdminAgent)
}

// Webhook inlet — PUBLIC: identity is the ?t= token alone; accepted
// and ignored calls answer the same silent 200 so existence never
// leaks.
func (routeAuths) ReceiveWebhookInPost() routeAuth { return Public() }

// Public to the token gate only: the handler checks the AI tool's own access
// token, which is not an OffiCraft credential.
func (routeAuths) McpInletMcpPost() routeAuth { return Public() }

// Public to the token gate only: the handler checks the link's own signed token.
func (routeAuths) McpFileMcpFileTokenGet() routeAuth { return Public() }

// What an AI tool needs before it has a token. None of it helps without the
// one-time code that only the owner's Allow produces.
func (routeAuths) McpResourceMetadataWellKnownOauthProtectedResourceMcpGet() routeAuth {
	return Public()
}
func (routeAuths) McpIssuerMetadataWellKnownOauthAuthorizationServerOauthGet() routeAuth {
	return Public()
}
func (routeAuths) McpRegisterOauthRegisterPost() routeAuth { return Public() }
func (routeAuths) McpTokenOauthTokenPost() routeAuth       { return Public() }

// Owner ruling: only the owner lets an outside tool in; the assistant can
// disconnect one but not allow one.
func (routeAuths) AnswerMcpConsentApiMcpConsentsPost() routeAuth { return Gated(principalOwner) }
func (routeAuths) ListMcpConnectionsApiMcpConnectionsGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) UpdateMcpConnectionApiMcpConnectionsConnectionIdPatch() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) DisconnectMcpToolApiMcpConnectionsConnectionIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) PostChatApiChatPost() routeAuth { return Gated(principalMachine) }
func (routeAuths) ListChatApiChatGet() routeAuth  { return Gated(principalMachine) }
func (routeAuths) GetChatAttachmentApiChatAttachmentAttachmentIdGet() routeAuth {
	return Gated(principalMachine).withShareSig(verifyAttachmentShareSig)
}

// Owner-only by owner ruling rc-30d61cdbd301: a minted link opens with
// no login and never expires, so only the Owner's share button may make
// one. Same ruling for GetDiffShareLinkApiDiffShareLinkGet.
func (routeAuths) GetChatAttachmentShareLinkApiChatAttachmentsAttachmentIdShareLinkGet() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) ListChatAttachmentsApiChatAttachmentsGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) UploadChatAttachmentApiChatAttachmentsPost() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) MarkChatReadApiChatMarkReadPost() routeAuth  { return Gated(principalMachine) }
func (routeAuths) ListChatReadsApiChatReadsGet() routeAuth     { return Gated(principalMachine) }
func (routeAuths) GetChatGroupsApiChatGroupsGet() routeAuth    { return Gated(principalOwner) }
func (routeAuths) UpdateChatGroupsApiChatGroupsPut() routeAuth { return Gated(principalOwner) }
func (routeAuths) GetChatSuggestedRepliesApiChatSuggestedRepliesGet() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) UpdateChatSuggestedRepliesApiChatSuggestedRepliesMemberIdPut() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) DeleteChatMessageApiChatMessageIdDelete() routeAuth { return Gated(principalOwner) }
func (routeAuths) CreateReplyCardApiReplyCardsPost() routeAuth        { return Gated(principalMachine) }
func (routeAuths) ListReplyCardsApiReplyCardsGet() routeAuth          { return Gated(principalMachine) }
func (routeAuths) ReplyCardCountApiReplyCardsCountGet() routeAuth     { return Gated(principalMachine) }
func (routeAuths) ChatUnreadCountApiChatUnreadCountGet() routeAuth    { return Gated(principalMachine) }
func (routeAuths) GetDiffApiDiffGet() routeAuth {
	return Gated(principalMachine).withShareSig(verifyDiffShareSig)
}
func (routeAuths) GetDiffShareLinkApiDiffShareLinkGet() routeAuth { return Gated(principalOwner) }
func (routeAuths) GetReplyCardApiReplyCardsCardIdGet() routeAuth  { return Gated(principalMachine) }
func (routeAuths) AnswerReplyCardApiReplyCardsCardIdAnswerPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ReanswerReplyCardApiReplyCardsCardIdAnswerPut() routeAuth {
	return Gated(principalAdminAgent)
}

// Owner ruling rc-3ff94b116970: the owner, an admin_agent or the
// card's OWN author may expire it. The author exception is a per-card
// fact, so it lives in the handler and the floor is principalAgent.
func (routeAuths) ExpireReplyCardApiReplyCardsCardIdExpirePost() routeAuth {
	return Gated(principalAgent)
}

// Off MCP so a value never lands in a tool call.
func (routeAuths) ProvideReplyCardSecretApiReplyCardsCardIdSecretPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) SnoozeReplyCardApiReplyCardsCardIdSnoozePut() routeAuth {
	return Gated(principalOwner)
}

// Owner-only: who outside may read and answer a member's card is the owner's call.
func (routeAuths) MakeReplyCardExternalApiReplyCardsCardIdExternalPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) UpdateReplyCardExternalApiReplyCardsCardIdExternalPatch() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) TurnReplyCardBackApiReplyCardsCardIdExternalDelete() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) RevokeExternalLinkApiReplyCardsCardIdExternalLinkDelete() routeAuth {
	return Gated(principalOwner)
}

// Owner-only: a link built on an address somebody else chose would hand the
// question and its answer to them.
func (routeAuths) PutExternalBaseUrlApiExternalBaseUrlPut() routeAuth { return Gated(principalOwner) }

// Owner-only: this call is the owner's consent that a member reads the answer.
func (routeAuths) ConfirmExternalAnswerApiReplyCardsCardIdExternalAnswerConfirmPost() routeAuth {
	return Gated(principalOwner)
}

// Owner-only: no member may read the value before the owner confirmed it.
func (routeAuths) RevealExternalSecretApiReplyCardsCardIdExternalAnswerSecretRevealPost() routeAuth {
	return Gated(principalOwner)
}

// Public: the link's signed token IS the gate, and it reaches one card.
func (routeAuths) GetExternalCardApiExternalCardsTokenGet() routeAuth { return Public() }
func (routeAuths) GetExternalCardAttachmentApiExternalCardsTokenAttachmentsAttachmentIdGet() routeAuth {
	return Public()
}
func (routeAuths) GetExternalCardBackgroundApiExternalCardsTokenBackgroundsIndexGet() routeAuth {
	return Public()
}
func (routeAuths) AnswerExternalCardApiExternalCardsTokenAnswerPost() routeAuth    { return Public() }
func (routeAuths) ProvideExternalSecretApiExternalCardsTokenSecretPost() routeAuth { return Public() }

func (routeAuths) IngestAgentContextApiAgentContextPost() routeAuth   { return Gated(principalMachine) }
func (routeAuths) IngestAgentActivityApiAgentActivityPost() routeAuth { return Gated(principalMachine) }
func (routeAuths) IngestTelemetryApiMonitoringTelemetryPost() routeAuth {
	return Gated(principalMachine)
}

// principalMachine so the warden clears the floor; each of the two report
// handlers below admits only the login's or upgrade's own machine.
func (routeAuths) ReportRuntimeLoginApiMonitoringRuntimeLoginPost() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) ReportRuntimeUpgradeApiMonitoringRuntimeUpgradePost() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) GetMonitoringApiMonitoringGet() routeAuth { return Gated(principalMachine) }

// Deliberately NOT an MCP tool: a cockpit indicator. Publishing
// it as a tool is a separate owner decision.
func (routeAuths) GetBackupHealthApiBackupHealthGet() routeAuth       { return Gated(principalAdminAgent) }
func (routeAuths) UpdateAccountApiAccountsAccountIdPatch() routeAuth  { return Gated(principalMachine) }
func (routeAuths) UpdateMachineApiMachinesMachineIdPatch() routeAuth  { return Gated(principalMachine) }
func (routeAuths) InstallScriptInstallShGet() routeAuth               { return Public() }
func (routeAuths) InstallMachineScriptInstallMachineShGet() routeAuth { return Public() }
func (routeAuths) ListMachinesApiMachinesGet() routeAuth              { return Gated(principalMachine) }
func (routeAuths) OnboardMachineApiMachinesPost() routeAuth           { return Gated(principalAdminAgent) }
func (routeAuths) MachineBootCommandApiMachinesMachineIdBootCommandGet() routeAuth {
	return Gated(principalAdminAgent)
}

// Public: the one-time claim code IS the gate (lifecycle.md
// §1.3).
func (routeAuths) ClaimMachineTokenApiMachinesClaimPost() routeAuth { return Public() }

// Owner only, unlike onboard/boot-command (admin_agent): its join code
// lets a machine join the encrypted channel, an AI member must not mint
// one.
func (routeAuths) MachineInstallCommandApiMachinesInstallCommandPost() routeAuth {
	return Gated(principalOwner)
}

// Public: the join code is the gate, and the handler refuses anything
// that did not arrive on a join connection of the channel.
func (routeAuths) ChannelJoinApiMachinesChannelJoinPost() routeAuth { return Public() }

// principalMachine, not principalAgent: the warden ranks machine, so
// a higher floor would lock it out. The warden-only property lives in
// the handler.
func (routeAuths) RenewMachineCredentialApiMachinesRenewCredentialPost() routeAuth {
	return Gated(principalMachine)
}

// Same floor as the renew seam above: the same warden asks it one
// poll earlier.
func (routeAuths) MachineCredentialPolicyApiMachinesCredentialPolicyGet() routeAuth {
	return Gated(principalMachine)
}

// principalMachine for the same reason as renew-credential: the warden
// ranks machine. The warden-only property lives in the handler.
func (routeAuths) RegisterMachineChannelKeyApiMachinesChannelKeyPost() routeAuth {
	return Gated(principalMachine)
}

// Public at the HTTP layer: the registered client key in the TLS
// handshake inside the WebSocket is the gate.
func (routeAuths) ChannelApiChannelGet() routeAuth { return Public() }

// Public at the HTTP layer, like the entry itself: the caller is the
// machine whose registered key the channel's TLS handshake proved, and
// the handler refuses anything that did not arrive through the channel.
// A bearer cannot be the gate here: these exist for the moment every
// bearer has stopped verifying (enforce mode rotated the key).
func (routeAuths) ChannelMachineCredentialApiChannelMachineCredentialPost() routeAuth {
	return Public()
}
func (routeAuths) ChannelMemberCredentialApiChannelMemberCredentialPost() routeAuth { return Public() }
func (routeAuths) ChannelStatusApiChannelStatusGet() routeAuth                      { return Gated(principalAdminAgent) }

// Owner personal security, like passkeys: an AI member must not switch it.
func (routeAuths) ChannelEnforceApiChannelEnforcePost() routeAuth { return Gated(principalOwner) }

// Owner only: what the assistant is asked to do is the Owner's call.
func (routeAuths) ChannelMigrationAskAssistantApiChannelMigrationAskAssistantPost() routeAuth {
	return Gated(principalOwner)
}

// Owner only: a browser key is the owner's device; an AI member must not
// add one.
func (routeAuths) RegisterBrowserChannelKeyApiChannelBrowserKeyPost() routeAuth {
	return Gated(principalOwner)
}

// Password join (OPAQUE), channel_join.go. Public and on the enforce
// allow-list: they carry OPAQUE messages and payloads sealed under the
// session key.
func (routeAuths) ChannelJoinStartApiChannelJoinStartPost() routeAuth   { return Public() }
func (routeAuths) ChannelJoinFinishApiChannelJoinFinishPost() routeAuth { return Public() }

// Passkey join, channel_join_passkey.go. Public: only a join
// connection reaches it, and the assertion is the gate.
func (routeAuths) ChannelPasskeyJoinStartApiChannelJoinPasskeyStartPost() routeAuth { return Public() }
func (routeAuths) ChannelPasskeyJoinFinishApiChannelJoinPasskeyFinishPost() routeAuth {
	return Public()
}
func (routeAuths) BootstrapHereApiMachinesMachineIdBootstrapHerePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) TeardownHereApiMachinesMachineIdTeardownHerePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) UninstallMachineApiMachinesMemberIdUninstallPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) UpgradeMachineApiMachinesMemberIdUpgradePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) StartRuntimeLoginApiMachinesMachineIdRuntimeLoginPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) GetRuntimeLoginApiMachinesMachineIdRuntimeLoginLoginIdGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) SubmitRuntimeLoginCodeApiMachinesMachineIdRuntimeLoginLoginIdCodePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) CancelRuntimeLoginApiMachinesMachineIdRuntimeLoginLoginIdCancelPost() routeAuth {
	return Gated(principalAdminAgent)
}

// Owner only: the message it sends says the Owner asked for this.
func (routeAuths) AskDiskCleanupApiMachinesMachineIdDiskCleanupAskAssistantPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) StartRuntimeUpgradeApiMachinesMachineIdRuntimeUpgradePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) GetRuntimeUpgradeApiMachinesMachineIdRuntimeUpgradeUpgradeIdGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) DeleteMachineApiMachinesMemberIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) WardenBinaryApiWardenBinaryGet() routeAuth           { return Public() }
func (routeAuths) AgentBinaryApiAgentBinaryGet() routeAuth             { return Public() }
func (routeAuths) BinariesSignatureApiBinariesSignatureGet() routeAuth { return Public() }
func (routeAuths) GetGlobalContextApiGlobalContextGet() routeAuth      { return Gated(principalMachine) }
func (routeAuths) ReplaceGlobalContextApiGlobalContextPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ResetGlobalContextApiGlobalContextResetPost() routeAuth {
	return Gated(principalAdminAgent)
}

// Boot-context documents: WRITE at admin_agent because this text
// lands in EVERY agent's boot context, and a broken 啟動步驟 fails
// silently (an agent that never boots cannot report it) — which is
// also why the reset route must work from the cockpit alone.
func (routeAuths) GetSystemInteractionApiSystemInteractionGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) ReplaceSystemInteractionApiSystemInteractionPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ResetSystemInteractionApiSystemInteractionResetPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) GetBootSequenceApiBootSequenceRuntimeKeyGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) ReplaceBootSequenceApiBootSequenceRuntimeKeyPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ResetBootSequenceApiBootSequenceRuntimeKeyResetPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) GetOffboardApiOffboardGet() routeAuth         { return Gated(principalMachine) }
func (routeAuths) ReplaceOffboardApiOffboardPost() routeAuth    { return Gated(principalAdminAgent) }
func (routeAuths) ResetOffboardApiOffboardResetPost() routeAuth { return Gated(principalAdminAgent) }

// Owner ruling rc-88e4ab40fe1d: one GENERIC route instead of a named
// trio per document (each trio adds tools to every agent's list).
// Floors are the named routes' floors. Read-only documents are
// refused on the write path (bootDocReadOnlyRefusal, 405), not by a
// floor — no principal can pass it.
func (routeAuths) GetBootDocApiBootDocsKindKeyGet() routeAuth      { return Gated(principalMachine) }
func (routeAuths) ReplaceBootDocApiBootDocsKindKeyPost() routeAuth { return Gated(principalAdminAgent) }
func (routeAuths) ResetBootDocApiBootDocsKindKeyResetPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ListRolesApiRolesGet() routeAuth           { return Gated(principalMachine) }
func (routeAuths) PeekDocSizesApiDocSizesGet() routeAuth     { return Gated(principalMachine) }
func (routeAuths) CreateRoleApiRolesPost() routeAuth         { return Gated(principalAdminAgent) }
func (routeAuths) GetRoleApiRolesRoleGet() routeAuth         { return Gated(principalMachine) }
func (routeAuths) UpdateRoleApiRolesRolePost() routeAuth     { return Gated(principalAdminAgent) }
func (routeAuths) ResetRoleApiRolesRoleResetPost() routeAuth { return Gated(principalAdminAgent) }
func (routeAuths) DeleteRoleApiRolesRoleDelete() routeAuth   { return Gated(principalAdminAgent) }

// Owner ruling rc-dc171587220c: READ stays on the machine floor —
// insight is separate, not private.
func (routeAuths) GetInsightApiInsightRoleKeyGet() routeAuth { return Gated(principalMachine) }

// principalAgent: per-ROLE authz is in the handler
// (insightWriteAuthz), and the row must not declare a floor lower
// than that gate.
func (routeAuths) ReplaceInsightApiInsightRoleKeyPost() routeAuth    { return Gated(principalAgent) }
func (routeAuths) PatchInsightApiInsightRoleKeyPatchPost() routeAuth { return Gated(principalAgent) }

// Same floor and handler gate as the other insight writes —
// deliberately not reset_role's admin_agent floor.
func (routeAuths) ResetInsightApiInsightRoleKeyResetPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) ResumeSummaryApiResumeSummaryGet() routeAuth       { return Gated(principalMachine) }
func (routeAuths) PeekResumeSummarySizeApiResumeSummarySizeGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) BootstrapApiBootstrapPost() routeAuth { return Gated(principalAdminAgent) }

// Task agent-write rows: the floor is only a floor — the real gate is
// the handler's executor guard (caller == executor, admin capability
// excepted; root AGENTS.md rule 4).
func (routeAuths) ListTasksApiTasksGet() routeAuth                   { return Gated(principalMachine) }
func (routeAuths) CreateTaskApiTasksPost() routeAuth                 { return Gated(principalAgent) }
func (routeAuths) TaskCountApiTasksCountGet() routeAuth              { return Gated(principalMachine) }
func (routeAuths) GetTaskApiTasksTaskIdGet() routeAuth               { return Gated(principalMachine) }
func (routeAuths) MarkTaskDoneApiTasksTaskIdMarkDonePost() routeAuth { return Gated(principalAgent) }

// Owner ruling rc-b896e3f641e7: a staff member may terminate its
// OWN task; the real gate is callerMayTerminateTask.
func (routeAuths) MarkTaskTerminatedApiTasksTaskIdMarkTerminatedPost() routeAuth {
	return Gated(principalAgent)
}

// The ONLY one of the four whose floor gates by itself: the
// task's own executor is a 403 on purpose, or it would have
// mark_task_done with no precondition.
func (routeAuths) ForceTaskDoneApiTasksTaskIdForceDonePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) SetTaskPriorityApiTasksTaskIdPriorityPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) SetTaskDueApiTasksTaskIdDuePost() routeAuth           { return Gated(principalAgent) }
func (routeAuths) PostTaskMessageApiTasksTaskIdMessagePost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) SubmitTaskPlanApiTasksTaskIdPlanPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) UpdateTaskApiTasksTaskIdPost() routeAuth         { return Gated(principalAgent) }

// Executor-guarded; the task's CREATOR gets no standing from having
// created it (owner ruling).
// Folded into update_task: the ROUTE stays for the frontend and
// existing HTTP clients, the TOOL does not.
func (routeAuths) UpdateTaskDescriptionApiTasksTaskIdDescriptionPost() routeAuth {
	return Gated(principalAgent)
}

// A blank title is a 400, not a clear, as create_task refuses one too
// (owner ruling rc-796541192519).
func (routeAuths) UpdateTaskTitleApiTasksTaskIdTitlePost() routeAuth { return Gated(principalAgent) }
func (routeAuths) MarkTaskDuplicatedApiTasksTaskIdMarkDuplicatedPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) UpdateTaskStepStatusApiTasksTaskIdStepsStepIdStatusPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) UpdateTaskStepNoteApiTasksTaskIdStepsStepIdNotePost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) PatchTaskStepNoteApiTasksTaskIdStepsStepIdNotePatchPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) GetTaskStepApiTasksTaskIdStepsStepIdGet() routeAuth { return Gated(principalMachine) }
func (routeAuths) SetTaskDepsApiTasksTaskIdDepsPost() routeAuth       { return Gated(principalAgent) }
func (routeAuths) ReassignTaskApiTasksTaskIdReassignPost() routeAuth  { return Gated(principalAgent) }

// Guarded by callerMayClaimTask: the SUCCESSOR, not the current
// executor.
func (routeAuths) ClaimTaskApiTasksTaskIdClaimPost() routeAuth          { return Gated(principalAgent) }
func (routeAuths) AddTaskArtifactApiTasksTaskIdArtifactPost() routeAuth { return Gated(principalAgent) }

// Same permission model as add (owner ruling 2026-07-18).
func (routeAuths) RemoveTaskArtifactApiTasksTaskIdArtifactArtifactIdDelete() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) ListTaskArtifactsApiTasksTaskIdArtifactsGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) UploadTaskArtifactApiTasksTaskIdArtifactsUploadPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) UploadReplaceTaskArtifactApiTasksTaskIdArtifactArtifactIdReplaceUploadPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) ReplaceTaskArtifactApiTasksTaskIdArtifactArtifactIdReplacePost() routeAuth {
	return Gated(principalAgent)
}

// MCPExclude by decision (T-60). Deliberately carries NEITHER the
// writes' executor guard NOR their terminal-task 409 (owner
// ruling, argued at artifactOnTask in api_tasks.go — read it
// before "fixing" this door).
func (routeAuths) ListTaskArtifactHistoryApiTasksTaskIdArtifactArtifactIdHistoryGet() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) GetWorkerBootContextApiOutsourceWorkersIdBootContextGet() routeAuth {
	return Gated(principalAdminAgent)
}

// Owner ruling rc-376a41719e62: a worker verb sits at the SAME floor
// as its staff twin (mira's admin_agent rank is for acts the owner
// delegates). So worker verbs have no rows of their own: the model
// edit, /deactivate, /force-stop, /accelerated-stop, /refocus,
// /relocate and /activate ride the staff {member_id} rows, which also
// accept a worker id (ow-…). Only the model edit's floor moved; do
// not "finish the job" by lowering refocus / relocate / stop /
// restart.
//
// Task manuals: the assignee field and delete are GOVERNANCE
// (admin_agent); the in-handler assignee gate answers 403 below that
// floor.
func (routeAuths) ListTaskManualsApiTaskManualsGet() routeAuth          { return Gated(principalMachine) }
func (routeAuths) CreateTaskManualApiTaskManualsPost() routeAuth        { return Gated(principalAgent) }
func (routeAuths) GetTaskManualApiTaskManualsTypeKeyGet() routeAuth     { return Gated(principalMachine) }
func (routeAuths) UpdateTaskManualApiTaskManualsTypeKeyPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) DeleteTaskManualApiTaskManualsTypeKeyDelete() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ResetTaskManualApiTaskManualsTypeKeyResetPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) PatchTaskSopApiTaskManualsTypeKeySopPatchPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) GetTaskManualSuggestedRepliesApiTaskManualSuggestedRepliesGet() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) UpdateTaskManualSuggestedRepliesApiTaskManualSuggestedRepliesTypeKeyPut() routeAuth {
	return Gated(principalOwner)
}

// Document history: READING is an MCP tool, restoring is not (owner
// rulings rc-b5fd1135e2dd, rc-b7d29de0eb9c).
func (routeAuths) ListDocumentHistoryApiDocumentHistoryKindKeyGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) GetDocumentSeedApiDocumentHistoryKindKeySeedGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) GetDocumentVersionApiDocumentHistoryKindKeyIdGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) RestoreDocumentHistoryApiDocumentHistoryKindKeyIdRestorePost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) ListDocsApiDocsGet() routeAuth              { return Gated(principalMachine) }
func (routeAuths) GetDocApiDocsSlugGet() routeAuth            { return Gated(principalMachine) }
func (routeAuths) GetDocAssetApiDocsAssetsNameGet() routeAuth { return Gated(principalMachine) }

// Custom themes on the MCP surface answer without bundles where they can
// (owner ruling rc-32ed1bfba080): a bundle carries its images; restoring
// whole bundles in the list would undo what made these tools callable.
func (routeAuths) ListThemesApiThemesGet() routeAuth         { return Gated(principalAdminAgent) }
func (routeAuths) GetThemeApiThemesThemeIdGet() routeAuth    { return Gated(principalAdminAgent) }
func (routeAuths) ImportThemeApiThemesImportPost() routeAuth { return Gated(principalAdminAgent) }

// The theme settings page saves through this route. On MCP a bundle
// is imported from a file instead: import_theme.
func (routeAuths) PutThemeApiThemesThemeIdPut() routeAuth       { return Gated(principalAdminAgent) }
func (routeAuths) DeleteThemeApiThemesThemeIdDelete() routeAuth { return Gated(principalAdminAgent) }
func (routeAuths) AcceleratedStopMemberApiMembersMemberIdAcceleratedStopPost() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) WriteLoreEntryApiLorePost() routeAuth                { return Gated(principalAgent) }
func (routeAuths) ListLoreEntriesApiLoreGet() routeAuth                { return Gated(principalAgent) }
func (routeAuths) SetLoreEntryStateApiLoreEntryIdStatePost() routeAuth { return Gated(principalAgent) }
func (routeAuths) BumpLoreEntryApiLoreEntryIdBumpPost() routeAuth      { return Gated(principalAgent) }
func (routeAuths) ListLoreBudgetsApiLoreBudgetsGet() routeAuth         { return Gated(principalAgent) }

// Owner only: the message it sends says the Owner asked for this.
func (routeAuths) AskLoreCleanupApiLoreCleanupAskAssistantPost() routeAuth {
	return Gated(principalOwner)
}
func (routeAuths) InsertTaskStepApiTasksTaskIdStepsPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) DeleteTaskStepApiTasksTaskIdStepsStepIdDeletePost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) ReorderTaskStepsApiTasksTaskIdStepsReorderPost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) SetLoreEntryScopeApiLoreEntryIdScopePost() routeAuth {
	return Gated(principalAdminAgent)
}

// Same floor as the outsource preview: the text embeds the full
// role definition and the member's 傳承.
func (routeAuths) GetMemberBootContextApiMembersMemberIdBootContextGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) ListSecretsApiSecretsGet() routeAuth             { return Gated(principalOwner) }
func (routeAuths) CreateSecretApiSecretsPost() routeAuth           { return Gated(principalOwner) }
func (routeAuths) UpdateSecretApiSecretsSecretIdPatch() routeAuth  { return Gated(principalOwner) }
func (routeAuths) DeleteSecretApiSecretsSecretIdDelete() routeAuth { return Gated(principalOwner) }

// Off MCP so a value never lands in a tool result.
func (routeAuths) ListSelfSecretsApiSelfSecretsGet() routeAuth          { return Gated(principalAgent) }
func (routeAuths) RevealSelfSecretsApiSelfSecretsRevealPost() routeAuth { return Gated(principalAgent) }
func (routeAuths) ListSharedDocsApiSharedDocsGet() routeAuth            { return Gated(principalMachine) }
func (routeAuths) CreateSharedDocApiSharedDocsPost() routeAuth          { return Gated(principalAgent) }
func (routeAuths) GetSharedDocApiSharedDocsDocIdGet() routeAuth         { return Gated(principalMachine) }
func (routeAuths) ReplaceSharedDocApiSharedDocsDocIdReplacePost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) ListSharedDocVersionsApiSharedDocsDocIdVersionsGet() routeAuth {
	return Gated(principalMachine)
}
func (routeAuths) RestoreSharedDocVersionApiSharedDocsDocIdVersionsVersionIdRestorePost() routeAuth {
	return Gated(principalAgent)
}
func (routeAuths) DeleteSharedDocApiSharedDocsDocIdDelete() routeAuth { return Gated(principalOwner) }
func (routeAuths) LoginProtectionApiAuthLoginProtectionGet() routeAuth {
	return Gated(principalAdminAgent)
}
func (routeAuths) EditLoreEntryApiLoreEntryIdPatch() routeAuth { return Gated(principalAgent) }
func (routeAuths) ListThemeSetsApiThemeSetsGet() routeAuth     { return Gated(principalAdminAgent) }
func (routeAuths) PutThemeSetApiThemeSetsSetIdPut() routeAuth  { return Gated(principalAdminAgent) }
func (routeAuths) DeleteThemeSetApiThemeSetsSetIdDelete() routeAuth {
	return Gated(principalAdminAgent)
}
