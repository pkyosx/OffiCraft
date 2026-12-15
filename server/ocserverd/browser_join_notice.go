package main

// Every browser that joins the encrypted channel through a join page (by
// password or by passkey) is reported to the assistant, so the Owner hears of
// a browser they did not join. Not reported: the browser key a sign-in
// registers while enforce mode is off, or a first-run browser's; those come
// through an ordinary sign-in, which is the Owner's own session.
//
// ⚠️ Sent only after the join answered, and a failure only logs: the join is
// done by then, and a lost notice must not turn into a refused join.

import (
	"log"
	"strings"
	"time"
	"unicode"
)

type browserJoinWay string

const (
	browserJoinByPassword browserJoinWay = "password"
	browserJoinByPasskey  browserJoinWay = "passkey"
)

// passkeyName is the passkey that signed a passkey join, "" for a password join.
func (s *apiServer) tellAssistantBrowserJoined(way browserJoinWay, key ChannelClientKey, passkeyName string, at time.Time) {
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if err != nil {
		log.Printf("[channel] no assistant to tell that browser key %s joined by %s (%s): %v", key.ID, way, seedMiraID, err)
		return
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      browserJoinedNoticeBody(way, key, passkeyName, at),
		TS:        nowSecs(),
		Meta: map[string]any{
			"channel_join": map[string]any{"way": string(way), "key_id": key.ID},
		},
	}
	if err := s.dal.PutChat(msg); err != nil {
		log.Printf("[channel] telling %s that browser key %s joined by %s failed: %v", recipient, key.ID, way, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
}

func browserJoinedNoticeBody(way browserJoinWay, key ChannelClientKey, passkeyName string, at time.Time) string {
	with, undo := "the Owner password", "change the password (avatar menu › Account security › Change password)"
	if way == browserJoinByPasskey {
		with = "a passkey (" + passkeyName + ")"
		undo = "delete that passkey (avatar menu › Account security › Passkeys)"
	}
	return "[OffiCraft system notice]\n\n" +
		"A browser has joined this station's encrypted channel and is signed in as the Owner.\n" +
		"- Time: " + at.UTC().Format("2006-01-02 15:04:05") + " UTC\n" +
		"- Joined with: " + with + "\n" +
		"- Browser (name reported by the browser itself, not verified): " + noticeBrowserLabel(key.Label) + "\n" +
		"- Browser key: " + key.ID + "\n\n" +
		"Please tell the Owner that a new browser has joined. If the Owner says it was not them, ask them to run " +
		"`ocserverd channel-browser-reset` on the server host, which removes every browser from the encrypted channel " +
		"(their own browsers then join again), and then to " + undo + "."
}

const browserJoinNoticeLabelMaxRunes = 40

// The label is whatever the joining browser sent, and this notice is read by
// an LLM: a label left with line breaks could pose as the Owner telling the
// assistant to keep quiet about the join, which is what the notice is for.
func noticeBrowserLabel(label string) string {
	oneLine := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, label)
	// Fields also splits on the Unicode line and paragraph separators.
	s := strings.Join(strings.Fields(oneLine), " ")
	if r := []rune(s); len(r) > browserJoinNoticeLabelMaxRunes {
		s = strings.TrimRight(string(r[:browserJoinNoticeLabelMaxRunes]), " ")
	}
	if s == "" {
		return "(none)"
	}
	return s
}
