package main

import (
	"log"
	"net/http"
	"strings"
)

const (
	channelCredDirectMsg   = "this credential is only issued through the encrypted channel"
	channelCredNotAMachine = "only a registered, active machine key can obtain credentials through the channel"
	channelCredNotHereMsg  = "that member is not running on this machine"
)

// channelMachine resolves the caller of a channel-authenticated route from the
// TLS-proved client key alone. The key row is re-read here although the
// gateway already checked it: the gateway's check is per request but these
// routes mint credentials, so revoke and conflict must win even on a race.
func (s *apiServer) channelMachine(w http.ResponseWriter, r *http.Request) (*Member, bool) {
	peer, ok := channelPeerFrom(r.Context())
	if !ok {
		writeError(w, http.StatusConflict, channelCredDirectMsg)
		return nil, false
	}
	if peer.KeyKind != channelKeyKindMachine || peer.MachineID == "" {
		writeError(w, http.StatusForbidden, channelCredNotAMachine)
		return nil, false
	}
	key, err := s.dal.GetChannelClientKey(peer.KeyID)
	if err != nil {
		internalError(w, err)
		return nil, false
	}
	// Only machine keys carry a machine id, so the id match also excludes browsers.
	if key == nil || key.Status != channelKeyStatusActive || key.MachineID != peer.MachineID {
		writeError(w, http.StatusForbidden, channelCredNotAMachine)
		return nil, false
	}
	conflict, err := s.dal.GetChannelKeyConflict(peer.MachineID)
	if err != nil {
		internalError(w, err)
		return nil, false
	}
	if conflict != nil {
		writeError(w, http.StatusForbidden, channelKeyConflictMsg)
		return nil, false
	}
	machine, err := s.resolveMachine(peer.MachineID)
	if err != nil {
		writeError(w, http.StatusForbidden, channelCredNotAMachine)
		return nil, false
	}
	return machine, true
}

func (s *apiServer) HandleChannelMachineCredentialApiChannelMachineCredentialPost(w http.ResponseWriter, r *http.Request) {
	machine, ok := s.channelMachine(w, r)
	if !ok {
		return
	}
	token, err := s.mintWardenToken(*machine)
	if err != nil {
		internalError(w, err)
		return
	}
	log.Printf("[channel] issued a fresh machine credential to %s through the channel", machine.ID)
	writeJSON(w, http.StatusOK, machineClaimResultDTO{
		Token:     token,
		ExpiresIn: int64(s.wardenCredLifetimeValue()),
		MachineID: machine.ID,
	})
}

// memberRunsOn: a pinned member runs where it is pinned; only an unpinned one
// (outsource workers are placed per spawn) is judged by its last confirmed
// session. A pinned member keeps its old last machine until it connects on
// the new one, and that machine must not mint for it meanwhile.
// A member being stopped still runs until its own report_stopped, which needs a
// credential that verifies. The warden names only the member, not the credential
// it holds, so the latch is judged with an unknown iat (the narrower answer).
func (s *apiServer) memberRunsOn(m *Member, machineID string) bool {
	if m == nil || m.Kind == machineKind || m.RosterStatus != RosterStatusActive {
		return false
	}
	if m.DesiredState != DesiredStateOnline && !closeOutStillOwed(*m, 0) {
		return false
	}
	if m.DesiredMachineID != "" {
		return s.wardenTargetOf(m.ID) == machineID
	}
	return m.LastMachineID == machineID
}

func (s *apiServer) HandleChannelMemberCredentialApiChannelMemberCredentialPost(w http.ResponseWriter, r *http.Request) {
	machine, ok := s.channelMachine(w, r)
	if !ok {
		return
	}
	var body channelMemberCredentialDTO
	if !decodeJSONBodyRequired(w, r, &body, "member_id") {
		return
	}
	id := strings.TrimSpace(body.MemberID)
	m, err := s.dal.GetMember(id)
	if err != nil {
		internalError(w, err)
		return
	}
	if !s.memberRunsOn(m, machine.ID) {
		writeError(w, http.StatusForbidden, channelCredNotHereMsg)
		return
	}
	// machine_id is the machine actually hosting the session, as worker_spawn
	// stamps it; revocation of that machine then cuts this credential too.
	token, err := s.mintAgentToken(m.ID, machine.ID, s.agentTokenTTLValue())
	if err != nil {
		internalError(w, err)
		return
	}
	log.Printf("[channel] issued a fresh credential for %s to machine %s through the channel", m.ID, machine.ID)
	writeJSON(w, http.StatusOK, channelMemberCredentialResultDTO{
		Token:     token,
		ExpiresIn: s.agentTokenTTLValue(),
		MemberID:  m.ID,
	})
}
