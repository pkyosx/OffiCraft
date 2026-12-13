package main

// When enforce mode turns on, the members still on a direct connection are cut
// off; the serve that cuts them sends the seeded assistant one system chat
// message naming them, the same mailbox path as auth_alert.go. Who was on a
// direct connection is an observation of this process's live streams, gone
// once the cut streams have closed, so the list is read before the cut
// (channelEnforceState.cutDirectStreams) and sent after it.

import (
	"errors"
	"log"
	"sort"
	"strings"
)

type channelCutOffMember struct {
	ID string
	// MachineID is the machine its cut stream named; "" when it named none.
	MachineID string
}

func (s *apiServer) prepareChannelEnforceNotice() func() {
	if s.hub == nil {
		return nil
	}
	var cutOff []channelCutOffMember
	for id := range s.hub.OnlineMembers() {
		if s.memberOnLegacyConnection(id) {
			cutOff = append(cutOff, channelCutOffMember{ID: id, MachineID: s.hub.MachineOf(id)})
		}
	}
	if len(cutOff) == 0 {
		return nil
	}
	return func() {
		// Off the request's goroutine, as auth_alert.go does: the request that
		// tripped the switch, any caller's, does not wait on the chat write.
		go surviveLockInTx("enforce-mode notice", func() { s.sendChannelEnforceNotice(cutOff) })
	}
}

type channelCutOffLine struct {
	id, name, machineID, machineName string
}

func (s *apiServer) sendChannelEnforceNotice(cutOff []channelCutOffMember) {
	members, err := s.dal.ListMembers()
	if err != nil {
		log.Printf("[channel] enforce mode notice not sent (the assistant will NOT be told who was cut off): %v", err)
		return
	}
	machineNames, err := s.dal.MachineDisplayNames()
	if err != nil {
		log.Printf("[channel] enforce mode notice not sent (the assistant will NOT be told who was cut off): %v", err)
		return
	}
	byID := map[string]Member{}
	for _, m := range members {
		byID[m.ID] = m
	}
	var restart, reinstall []channelCutOffLine
	var ids []string
	serverHostRemoved := false
	for _, c := range cutOff {
		m, ok := byID[c.ID]
		// The legacy list of the channel page: active members, not wardens. A
		// member the Owner or the assistant is stopping still holds its stream
		// until it is down; told to start it, the assistant would undo the stop.
		if !ok || m.RosterStatus != RosterStatusActive || m.Kind == machineKind || m.DesiredState != DesiredStateOnline {
			continue
		}
		line := channelCutOffLine{id: m.ID, name: m.Name, machineID: c.MachineID}
		if line.machineID == "" {
			line.machineID = m.LastMachineID
		}
		joined := line.machineID == ""
		if line.machineID != "" {
			line.machineName = machineNames[line.machineID]
			if machine, ok := byID[line.machineID]; ok && line.machineName == "" {
				line.machineName = machine.Name
			}
			// A live key is what lets the restarted member in, also on a machine
			// marked red because another key tried to register for it.
			live, err := s.dal.LiveMachineChannelKey(line.machineID)
			if err != nil {
				log.Printf("[channel] enforce mode notice not sent (the assistant will NOT be told who was cut off): %v", err)
				return
			}
			joined = live != nil
		}
		if joined {
			restart = append(restart, line)
		} else {
			reinstall = append(reinstall, line)
			if line.machineID == ServerSelfHost {
				if serverHostRemoved, err = s.dal.MachineKeyRemoved(ServerSelfHost); err != nil {
					log.Printf("[channel] enforce mode notice not sent (the assistant will NOT be told who was cut off): %v", err)
					return
				}
			}
		}
		ids = append(ids, m.ID)
	}
	if len(ids) == 0 {
		return
	}
	sort.Strings(ids)
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if err != nil {
		if !errors.Is(err, errNotFound) {
			log.Printf("[channel] enforce mode notice not sent: look up the assistant (%s): %v", seedMiraID, err)
			return
		}
		log.Printf("[channel] no assistant (%s) to tell that enforce mode cut off %s", seedMiraID, strings.Join(ids, ", "))
		return
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      channelEnforceNoticeBody(restart, reinstall, serverHostRemoved, recipient),
		TS:        nowSecs(),
		Meta: map[string]any{
			"channel_enforce_cut_off": map[string]any{"member_ids": ids},
		},
	}
	if err := s.dal.PutChat(msg); err != nil {
		log.Printf("[channel] enforce mode notice to %s not stored (the assistant will NOT be told who was cut off): %v", recipient, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
}

func (l channelCutOffLine) text() string {
	out := "- " + l.name + " (" + l.id + ")"
	switch {
	case l.machineID == "":
		return out + ", machine not known"
	case l.machineName == "" || l.machineName == l.machineID:
		return out + ", on " + l.machineID
	}
	return out + ", on " + l.machineName + " (" + l.machineID + ")"
}

func channelCutOffLines(lines []channelCutOffLine) string {
	sort.Slice(lines, func(i, j int) bool { return lines[i].id < lines[j].id })
	parts := make([]string, 0, len(lines))
	for _, l := range lines {
		parts = append(parts, l.text())
	}
	return strings.Join(parts, "\n")
}

// 🔴 What it tells the assistant to do is what the tools do to a member whose
// stream was cut: refocus_member and accelerated_stop_member need a live
// stream (409 otherwise), force_stop_member leaves desired_state offline,
// activate_member on a member with no live stream dispatches a robust STOP and
// then reconciles a START, and install_warden_on_server_host joins the server
// host with a join code, refused to an admin agent once the Owner removed the
// server host's key. Change the advice with those handlers.
func channelEnforceNoticeBody(restart, reinstall []channelCutOffLine, serverHostRemoved bool, assistantID string) string {
	const startOne = "call get_member first: if it is online, it has already been started again, so leave it. " +
		"Otherwise call activate_member with its id"
	var b strings.Builder
	b.WriteString("[OffiCraft system notice]\n\n" +
		"Enforce mode of the encrypted channel has just been turned on: this station now accepts only requests " +
		"that come through the encrypted channel. The members below were still connected the old direct way, so " +
		"they have been cut off: they cannot reach the station, and messages and refocus requests do not reach " +
		"them. A member that is started again connects through the encrypted channel by itself. Please get them " +
		"started again.")
	if len(restart) > 0 {
		b.WriteString("\n\nStart these members again:\n" + channelCutOffLines(restart) + "\n\n" +
			"For each of them, " + startOne + ": the station stops the member's old session on its machine " +
			"and starts a new one. Do not use refocus_member or accelerated_stop_member: they reach a member only " +
			"through the connection that was cut. Do not use force_stop_member: it stops the member and leaves it " +
			"down. If a member is still not online about ten minutes after activate_member, tell the Owner.")
	}
	if len(reinstall) > 0 {
		serverHost := false
		for _, l := range reinstall {
			serverHost = serverHost || l.machineID == ServerSelfHost
		}
		b.WriteString("\n\nThese members run on a machine that has not joined the encrypted channel, so do not start " +
			"them again: that machine's warden cannot reach the station either, and a start would not arrive.\n" +
			channelCutOffLines(reinstall) + "\n\n" +
			"A machine joins when its warden is reinstalled with a new install command, which only the Owner can " +
			"generate: ask the Owner to reinstall the warden on each machine named here.")
		if serverHost && !serverHostRemoved {
			b.WriteString(" The station's own machine (" + ServerSelfHost + ") is the exception: " +
				"install_warden_on_server_host reinstalls its warden and joins it, and you can call it yourself.")
		}
		b.WriteString(" Call list_machines to see whether a machine is online again. Once it is, for each of its " +
			"members listed here, " + startOne + ".")
	}
	for _, l := range append(append([]channelCutOffLine(nil), restart...), reinstall...) {
		if l.id == assistantID {
			b.WriteString("\n\nYou (" + assistantID + ") are on this list too: this message reaches you only once you " +
				"are back on the encrypted channel, so there is nothing to do for yourself. Take care of the others.")
			break
		}
	}
	return b.String()
}
