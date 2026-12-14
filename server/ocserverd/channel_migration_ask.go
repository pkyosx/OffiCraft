package main

import (
	"errors"
	"log"
	"net/http"
	"strings"

	"ocserverd/txguard"
)

const (
	channelMigrationAskSent        = "sent"
	channelMigrationAskAlreadySent = "already_sent"
	channelMigrationAskNotNeeded   = "not_needed"

	channelMigrationNoAssistantMsg = "there is no assistant (" + seedMiraID + ") on the roster to ask"
)

// channelMigrationAsk remembers what the last message named, so pressing the
// button again does not repeat it. Process memory: after a restart the next
// press sends again.
type channelMigrationAsk struct {
	mu       txguard.Mutex
	lastSent string
}

func (m channelMigration) askKey() string {
	var b strings.Builder
	for _, x := range m.machines {
		b.WriteString("machine " + x.MachineID + " " + x.Reason + "\n")
	}
	for _, x := range m.members {
		b.WriteString("member " + x.MemberID + "\n")
	}
	return b.String()
}

func (s *apiServer) HandleChannelMigrationAskAssistantApiChannelMigrationAskAssistantPost(w http.ResponseWriter, r *http.Request) {
	mig, err := s.channelMigrationState()
	if err != nil {
		internalError(w, err)
		return
	}
	if mig.complete() {
		writeJSON(w, http.StatusOK, channelMigrationAskResultDTO{Outcome: channelMigrationAskNotNeeded})
		return
	}
	s.channelMigrationAsk.mu.Lock()
	defer s.channelMigrationAsk.mu.Unlock()
	key := mig.askKey()
	if key == s.channelMigrationAsk.lastSent {
		writeJSON(w, http.StatusOK, channelMigrationAskResultDTO{Outcome: channelMigrationAskAlreadySent})
		return
	}
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusConflict, channelMigrationNoAssistantMsg)
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	body, err := s.channelMigrationAskBody(mig, recipient)
	if err != nil {
		internalError(w, err)
		return
	}
	machineIDs, memberIDs := []string{}, []string{}
	for _, m := range mig.machines {
		machineIDs = append(machineIDs, m.MachineID)
	}
	for _, m := range mig.members {
		memberIDs = append(memberIDs, m.MemberID)
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      body,
		TS:        nowSecs(),
		Meta: map[string]any{
			"channel_migration": map[string]any{"machine_ids": machineIDs, "member_ids": memberIDs},
		},
	}
	if err := s.dal.PutChat(msg); err != nil {
		internalError(w, err)
		return
	}
	s.channelMigrationAsk.lastSent = key
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
	log.Printf("[channel] asked %s to help move %d machine(s) and %d member(s) to the encrypted channel",
		recipient, len(machineIDs), len(memberIDs))
	writeJSON(w, http.StatusOK, channelMigrationAskResultDTO{Outcome: channelMigrationAskSent})
}

func channelMachineLabel(name, id string) string {
	if name == "" || name == id {
		return id
	}
	return name + " (" + id + ")"
}

// 🔴 The advice names what the tools do: refocus_member needs the member's
// live stream (it has one: it is online the old way) and restarts its session,
// which connects through the warden's channel only on a machine that has
// joined; install_warden_on_server_host joins the server host with a join code
// and is open to an admin agent; any other machine joins only through an
// install command, which only the Owner can generate. Change the advice with
// those handlers.
func (s *apiServer) channelMigrationAskBody(mig channelMigration, assistantID string) (string, error) {
	names, err := s.dal.MachineDisplayNames()
	if err != nil {
		return "", err
	}
	unjoined := map[string]bool{}
	for _, m := range mig.machines {
		unjoined[m.MachineID] = true
	}
	var b strings.Builder
	b.WriteString("[OffiCraft system notice]\n\n" +
		"The Owner wants this station to accept only the encrypted channel. That can be turned on once everything " +
		"has moved to the encrypted channel, and what is listed below has not moved yet. Please help the Owner finish.")
	self := false
	var others []channelUnmigratedMemberDTO
	for _, m := range mig.members {
		if m.MemberID == assistantID {
			self = true
			continue
		}
		others = append(others, m)
	}
	if len(others) > 0 {
		b.WriteString("\n\nThese members are online but still connected the old, unencrypted way:")
		onUnjoined := false
		for _, m := range others {
			line := "\n- " + m.Name + " (" + m.MemberID + ")"
			machineID := ""
			if s.hub != nil {
				machineID = s.hub.MachineOf(m.MemberID)
			}
			if machineID != "" {
				line += ", on " + channelMachineLabel(names[machineID], machineID)
				onUnjoined = onUnjoined || unjoined[machineID]
			}
			b.WriteString(line)
		}
		b.WriteString("\n\nFor each of them, call refocus_member with its id: the member starts a new session, and the " +
			"new session connects through the encrypted channel by itself.")
		if onUnjoined {
			b.WriteString(" A member on a machine listed below can move only once that machine has joined, so refocus " +
				"it after the machine is online again.")
		}
	}
	if len(mig.machines) > 0 {
		b.WriteString("\n\nThese machines have not joined the encrypted channel:")
		serverHost := false
		for _, m := range mig.machines {
			reason := "not joined yet"
			if m.Reason == channelMachineConflict {
				reason = "key conflict (marked red on the machines page)"
			}
			b.WriteString("\n- " + channelMachineLabel(m.Name, m.MachineID) + ": " + reason)
			serverHost = serverHost || m.MachineID == ServerSelfHost
		}
		b.WriteString("\n\nA machine joins when its warden is installed again with a new install command, and only the " +
			"Owner can do that: ask the Owner to open Monitor › Machines, choose Install for the machine, and run the " +
			"command shown there on that machine. If the Owner no longer uses a machine, ask them to delete it instead " +
			"(Delete in the machine name's menu).")
		if serverHost {
			b.WriteString(" The station's own machine (" + ServerSelfHost + ") is the exception: you can call " +
				"install_warden_on_server_host yourself to install it again.")
		}
		b.WriteString(" Call list_machines to see when a machine is online again.")
	}
	if self {
		b.WriteString("\n\nYou (" + assistantID + ") are still connected the old way too: once the rest is done, call " +
			"restart_self, and your new session connects through the encrypted channel.")
	}
	b.WriteString("\n\nWhen everything listed here is done, tell the Owner that the encrypted channel can now be turned " +
		"on: Account security › Encrypted channel.")
	return b.String(), nil
}
