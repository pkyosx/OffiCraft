package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"net/http"
)

const (
	loreCleanupManualKey = "builtin-lore-cleanup"

	loreCleanupNoLoreMsg = "there is no lore to tidy up"
)

func (s *apiServer) HandleAskLoreCleanupApiLoreCleanupAskAssistantPost(w http.ResponseWriter, r *http.Request) {
	entries, err := s.dal.ListLoreEntriesPage(loreListFilter{States: []string{LoreStatePinned, LoreStateActive}}, -1, 0)
	if err != nil {
		internalError(w, err)
		return
	}
	if len(entries) == 0 {
		writeError(w, http.StatusConflict, loreCleanupNoLoreMsg)
		return
	}
	outcome, err := s.askAssistant(&s.loreCleanupAsks, "", loreCleanupAskKey(entries), func(string) (assistantAskMessage, error) {
		return assistantAskMessage{
			Body: loreCleanupAskBody(len(entries)),
			Meta: map[string]any{"lore_cleanup": map[string]any{"entry_count": len(entries)}},
		}, nil
	})
	if err != nil {
		writeAskAssistantError(w, err)
		return
	}
	if outcome == assistantAskSent {
		log.Printf("[lore] asked the assistant to tidy up %d entries", len(entries))
	}
	writeJSON(w, http.StatusOK, loreCleanupAskResultDTO{Outcome: outcome})
}

// loreCleanupAskKey changes when any pinned or active entry is added, edited,
// moved, bumped, pinned or retired.
func loreCleanupAskKey(entries []LoreEntry) string {
	h := sha256.New()
	for _, e := range entries {
		_, _ = fmt.Fprintf(h, "%q %q %q %q %q %q %q %v\n",
			e.ID, e.ScopeKind, e.ScopeKey, e.State, e.LoreType, e.Title, e.Body, e.EffectiveTS)
	}
	return hex.EncodeToString(h.Sum(nil))
}

// Every member is told to open a card before it creates any task. The Owner
// ruled that pressing the button already is that confirmation, so the message
// has to say it.
func loreCleanupAskBody(count int) string {
	manual, _ := builtinTaskManualFor(loreCleanupManualKey)
	entries := fmt.Sprintf("%d entries that are pinned or active", count)
	if count == 1 {
		entries = "1 entry that is pinned or active"
	}
	return "[OffiCraft system notice]\n\n" +
		"The Owner pressed the button on the Lore page that asks you to tidy up the lore. The station has " + entries +
		". The Owner has not chosen a scope.\n\n" +
		"Create a task with the built-in task manual \"" + manual.DisplayName + "\" (type_key " + manual.TypeKey +
		") and follow the manual. If that manual already has an unfinished task, continue that one instead.\n\n" +
		"The Owner's press is the confirmation for creating this task, so do not open a card for that. It does not approve " +
		"changing any document or entry: the Owner chooses the scope and approves the changes first, as the manual says. " +
		"Tell the Owner in chat when you start."
}
