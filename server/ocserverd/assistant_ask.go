package main

import (
	"errors"
	"net/http"

	"ocserverd/txguard"
)

const (
	assistantAskSent        = "sent"
	assistantAskAlreadySent = "already_sent"

	noAssistantToAskMsg = "there is no assistant (" + seedMiraID + ") on the roster to ask"
)

var errNoAssistantToAsk = errors.New(noAssistantToAskMsg)

// assistantAsks remembers, for one button that has the system ask the
// assistant for something, what the last message about each subject named, so
// pressing the button again does not repeat it. Each button has its own;
// subject tells apart what one button asks about (a machine id), and is "" when
// it only ever asks about one thing. Process memory: after a restart the next
// press sends again.
type assistantAsks struct {
	mu       txguard.Mutex
	lastSent map[string]string
}

type assistantAskMessage struct {
	Body string
	Meta map[string]any
}

// askAssistant sends the assistant one system chat message, unless the last
// one about subject had the same key. compose runs only when a message is
// about to be sent.
func (s *apiServer) askAssistant(asks *assistantAsks, subject, key string, compose func(assistantID string) (assistantAskMessage, error)) (string, error) {
	asks.mu.Lock()
	defer asks.mu.Unlock()
	if last, asked := asks.lastSent[subject]; asked && last == key {
		return assistantAskAlreadySent, nil
	}
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if errors.Is(err, errNotFound) {
		return "", errNoAssistantToAsk
	}
	if err != nil {
		return "", err
	}
	content, err := compose(recipient)
	if err != nil {
		return "", err
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      content.Body,
		TS:        nowSecs(),
		Meta:      content.Meta,
	}
	if err := s.dal.PutChat(msg); err != nil {
		return "", err
	}
	if asks.lastSent == nil {
		asks.lastSent = map[string]string{}
	}
	asks.lastSent[subject] = key
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
	return assistantAskSent, nil
}

func writeAskAssistantError(w http.ResponseWriter, err error) {
	if errors.Is(err, errNoAssistantToAsk) {
		writeError(w, http.StatusConflict, noAssistantToAskMsg)
		return
	}
	internalError(w, err)
}
