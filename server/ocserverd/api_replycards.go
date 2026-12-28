package main

// Answering is governance: owner / admin only.

import (
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"unicode/utf8"
)

const (
	replyCardKindDecision = "decision"
	replyCardKindAction   = "action"
	replyCardKindSecret   = "secret"

	replyCardStatusWaiting  = "waiting"
	replyCardStatusAnswered = "answered"
	replyCardStatusExpired  = "expired"

	// Single ≤4: a longer road list is an unconverged question, not a choice.
	// Multi lists whatever the world holds, so a six-item ask must fit.
	replyCardMaxOptionsSingle = 4
	replyCardMaxOptionsMulti  = 20

	replyCardSelectModeSingle = "single"
	replyCardSelectModeMulti  = "multi"

	// Retention of the recent answered AND expired panes (SPEC: 已回覆 keeps one day).
	replyCardRecentWindowSecs = 24 * 60 * 60

	replyCardAnswerTextPreview = 200

	replyCardExcerptTooLongMsg = "reply_excerpt is %d chars, over the %d-char limit — it is " +
		"refused rather than shortened; quote a shorter piece of the card"

	replyCardAnswerInlineAttachmentMsg = "an answer attachment must reference an uploaded " +
		"file by id; inline data_b64 is not accepted here (upload it first via " +
		"POST /api/chat/attachments or ocagent upload, then send its id)"
)

// The payload is a hint, never the answer (spec/sse.md §2.2). The hub always
// delivers to the owner cockpit; the audience adds the initiator and the
// executor of the card's open task, and ocagent handleReplyCard keeps a card
// whose from or task_executor is itself.
func (s *apiServer) publishReplyCard(c ReplyCard, trigger string) {
	_, executor, err := s.cardTaskRef(c)
	if err != nil {
		taskLog("reply card %s: task executor lookup failed (only the author is told): %v", c.ID, err)
	}
	s.publishReplyCardTo(c, executor, audienceMembers(c.FromMember, executor), trigger)
}

func (s *apiServer) publishReplyCardTo(c ReplyCard, executor string, audience Audience, trigger string) {
	s.hub.Publish("reply_card", "patch", "reply_card", wireOwnerID+"::"+c.ID,
		map[string]any{"id": c.ID, "from": c.FromMember, "status": c.Status, "task_executor": executor},
		audience, trigger)
}

// A snooze that runs out is never written back: the stored stamp simply falls
// behind the clock, so every reader decides against now.
func replyCardSnoozedUntil(c ReplyCard, now float64) *float64 {
	if c.Status != replyCardStatusWaiting || c.SnoozedUntilTS <= now {
		return nil
	}
	ts := c.SnoozedUntilTS
	return &ts
}

func replyCardRecentSince(now float64) float64 {
	return now - replyCardRecentWindowSecs
}

// Waiting cards read oldest first, settled ones newest first.
func (s *apiServer) replyCardPane(status string, now float64) ([]ReplyCard, error) {
	switch status {
	case replyCardStatusAnswered:
		cards, err := s.dal.ListReplyCardsAnsweredSince(replyCardRecentSince(now))
		return newestSettledFirst(cards), err
	case replyCardStatusExpired:
		cards, err := s.dal.ListReplyCardsExpiredSince(replyCardRecentSince(now))
		return newestSettledFirst(cards), err
	default:
		return s.dal.ListWaitingReplyCards()
	}
}

// A secret card can expire after its answer, so the later time is the one that settled it.
func newestSettledFirst(cards []ReplyCard) []ReplyCard {
	sort.SliceStable(cards, func(i, j int) bool {
		return max(cards[i].AnsweredTS, cards[i].ExpiredTS) > max(cards[j].AnsweredTS, cards[j].ExpiredTS)
	})
	return cards
}

func validateReplyCardOptions(options []ReplyCardOptionDTO, selectMode string) ([]ReplyCardOption, string) {
	if len(options) == 0 {
		return nil, "options must carry at least one choice"
	}
	maxOptions, modeLabel := replyCardMaxOptionsSingle, replyCardSelectModeSingle
	if selectMode == replyCardSelectModeMulti {
		maxOptions, modeLabel = replyCardMaxOptionsMulti, replyCardSelectModeMulti
	}
	if len(options) > maxOptions {
		return nil, "a " + modeLabel + "-select card may carry at most " +
			strconv.Itoa(maxOptions) + " options"
	}
	out := make([]ReplyCardOption, len(options))
	picks := 0
	for i, opt := range options {
		out[i].Text = trimString(opt.Text)
		if out[i].Text == "" {
			return nil, "options must not be blank"
		}
		out[i].AIPick = opt.AiPick != nil && *opt.AiPick
		if out[i].AIPick {
			picks++
		}
	}
	if selectMode == replyCardSelectModeSingle && picks > 1 {
		return nil, "a single-select card may mark at most one option ai_pick"
	}
	return out, ""
}

// Stored canonical (deduped, ascending, nil for none) because readers compare
// stored answers to spot a revision: a mere click-order difference was once
// read as a changed answer and swallowed a delivery.
func normalizeAnswerOptionIdxs(idxs []int) []int {
	if len(idxs) == 0 {
		return nil
	}
	seen := make(map[int]bool, len(idxs))
	out := make([]int, 0, len(idxs))
	for _, i := range idxs {
		if seen[i] {
			continue
		}
		seen[i] = true
		out = append(out, i)
	}
	sort.Ints(out)
	return out
}

// about names a task without holding a step; t and step bind one, and a card
// does one or the other.
func (s *apiServer) openReplyCard(
	actor string, body ReplyCardCreateDTO, t *Task, step *TaskStep, about *Task, trigger string,
) (*ReplyCard, string, error) {
	if about != nil && (t != nil || step != nil) {
		return nil, "", errors.New("refusing to mint a reply card that both binds a step and " +
			"names a task without one")
	}
	if about != nil && about.ID == "" {
		return nil, "", errors.New("refusing to mint a reply card about a task with a blank id")
	}
	taskID, taskStepID := "", ""
	if t != nil {
		taskID = t.ID
	}
	if step != nil {
		taskStepID = step.ID
	}
	if taskID != "" && taskStepID == "" {
		return nil, "", errors.New("refusing to mint a reply card bound to task '" +
			taskID + "' with no step: a step-less task binding places no waiting_owner hold " +
			"and orphans the card when the task closes")
	}
	if taskStepID != "" && taskID == "" {
		return nil, "", errors.New("refusing to mint a reply card bound to step '" +
			taskStepID + "' with no task: the step's task is what the hold derives")
	}
	if (t == nil) != (step == nil) {
		return nil, "", errors.New("refusing to mint a reply card from a half-resolved " +
			"binding: the task and the step must be resolved together or not at all")
	}
	// The generated enum types are never Valid()-checked on decode, so this
	// closed-set check (and select_mode's below) is the only one, and it must
	// answer 400, not 422 (conformance/test_reply_cards.py pins it).
	kind := trimString(string(body.Kind))
	if kind != replyCardKindDecision && kind != replyCardKindAction && kind != replyCardKindSecret {
		return nil, "kind must be 'decision' or 'action' or 'secret'", nil
	}
	summary := trimString(body.Summary)
	if summary == "" {
		return nil, "summary must not be blank", nil
	}
	selectMode := replyCardSelectModeSingle
	if body.SelectMode != nil {
		selectMode = trimString(string(*body.SelectMode))
	}
	if selectMode != replyCardSelectModeSingle && selectMode != replyCardSelectModeMulti {
		return nil, "select_mode must be 'single' or 'multi'", nil
	}
	external := body.External != nil && *body.External
	externalWaitingFor, problem := trimmedOrEmpty(body.ExternalWaitingFor), ""
	if external {
		externalWaitingFor, problem = externalWaitingForOf("external_waiting_for", externalWaitingFor)
	} else if externalWaitingFor != "" {
		problem = "external_waiting_for is only for a card with external=true"
	} else if boolOr(body.ExternalAllowAttachments, false) {
		problem = "external_allow_attachments is only for a card with external=true"
	}
	if problem != "" {
		return nil, problem, nil
	}
	var options []ReplyCardOption
	if kind == replyCardKindSecret {
		if len(body.Options) > 0 {
			return nil, "a secret card must not carry options", nil
		}
		selectMode = replyCardSelectModeSingle
	} else if options, problem = validateReplyCardOptions(body.Options, selectMode); problem != "" {
		return nil, problem, nil
	}
	var inputs []ChatAttachmentInputDTO
	if body.Attachments != nil {
		inputs = *body.Attachments
	}
	if len(inputs) > chatAttachmentsMaxCount {
		return nil, "a reply card may carry at most 10 attachments", nil
	}
	resolved, status, problem := s.resolveChatAttachmentInputs(inputs)
	if problem != "" {
		if status != http.StatusBadRequest {
			return nil, "", errors.New(problem)
		}
		return nil, problem, nil
	}
	refs, fresh := pendingAttachments(resolved)
	now := nowSecs()
	cardID := "rc-" + newHexID(12)
	meta := map[string]any{"reply_card_id": cardID}
	if len(refs) > 0 {
		// Mirrored into the message meta: the attachment gallery and the blob
		// GC's candidate walk read message meta only; the card's own column is
		// what vetoes GC.
		meta["attachments"] = refs
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    actor,
		Recipient: wireOwnerID,
		Body:      summary,
		TS:        now,
		Meta:      meta,
	}
	card := ReplyCard{
		ID:            cardID,
		FromMember:    msg.Sender,
		Kind:          kind,
		Summary:       summary,
		Body:          strOrEmpty(body.Body),
		Options:       options,
		SelectMode:    selectMode,
		Status:        replyCardStatusWaiting,
		CreatedTS:     now,
		ChatMessageID: msg.ID,
		Attachments:   refs,
		TaskID:        taskID,
		TaskStepID:    taskStepID,
	}
	if about != nil {
		card.TaskID = about.ID
	}
	if external {
		if err := s.externalBaseURLGate(); err != nil {
			return nil, "", err
		}
		card.IsExternal = true
		card.ExternalWaitingFor = externalWaitingFor
		card.ExternalAllowAttachments = boolOr(body.ExternalAllowAttachments, false)
	}
	language := s.displayLanguageSnapshot()
	var heldTask *Task
	switch {
	case about != nil:
		err := s.dal.inTx(func(tx *writeTx) error {
			cur, err := getTaskOn(tx, about.ID)
			if err != nil {
				return err
			}
			if err := cardAboutTaskRefusal(cur, about.ID); err != nil {
				return err
			}
			return putReplyCardWithChatOn(tx, card, msg, fresh)
		})
		if err != nil {
			return nil, "", err
		}
	case step == nil:
		if err := s.dal.PutReplyCardWithChat(card, msg, fresh); err != nil {
			return nil, "", err
		}
	default:
		err := s.dal.inTx(func(tx *writeTx) error {
			cur, err := getTaskOn(tx, taskID)
			if err != nil {
				return err
			}
			if err := cardBindingTaskRefusal(cur, taskID); err != nil {
				return err
			}
			st, err := getTaskStepOn(tx, taskStepID)
			if err != nil {
				return err
			}
			if err := cardBindingStepRefusal(st, taskID, taskStepID); err != nil {
				return err
			}
			held, err := prepareStepHeldByCardOn(tx, cur, st, card, now, language)
			if err != nil {
				return err
			}
			heldTask = held
			return putReplyCardWithChatStepAndTaskOn(tx, card, msg, fresh, *st, held)
		})
		if err != nil {
			return nil, "", err
		}
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), actor)
	s.publishReplyCard(card, actor)
	if heldTask != nil {
		s.publishTask(*heldTask, trigger)
	}
	if !waitsOnOwner(card) {
		return &card, "", nil
	}
	title, pushBody := "OffiCraft: decision needed", "You have a new reply card."
	if language == "zh" {
		title, pushBody = "OffiCraft：需要你決定", "你有一張新的請示卡。"
	}
	s.enqueueWebPush(webPushPayload{
		Kind: "reply_card", ChatMessageID: msg.ID, ReplyCardID: card.ID,
		Title: title, Body: pushBody,
		NeedsDecision: card.Status == replyCardStatusWaiting,
	})
	return &card, "", nil
}

func (s *apiServer) publishReplyCardToOwnerOnly(c ReplyCard, trigger string) {
	_, executor, err := s.cardTaskRef(c)
	if err != nil {
		taskLog("reply card %s: task executor lookup failed for an owner-only delta: %v", c.ID, err)
	}
	s.publishReplyCardTo(c, executor, audienceOwnerOnly(), trigger)
}

func (s *apiServer) replyCardDTOOf(c ReplyCard) (replyCardDTO, error) {
	dto := newReplyCardDTO(c)
	dto.SnoozedUntilTS = replyCardSnoozedUntil(c, nowSecs())
	ref, executor, err := s.cardTaskRef(c)
	dto.Task, dto.TaskExecutor = ref, executor
	return dto, err
}

// The executor is read live rather than stored on the card so that the
// notifications follow a reassignment, and the status, priority and due date so
// that the card shows them as the task has them now. A closed task has no one left to tell.
func (s *apiServer) cardTaskRef(c ReplyCard) (*taskRefDTO, string, error) {
	if c.TaskID == "" {
		return nil, "", nil
	}
	t, err := s.dal.GetTask(c.TaskID)
	if err != nil || t == nil {
		return nil, "", err
	}
	executor := ""
	if !TaskIsTerminal(t.Status) {
		executor = actingExecutorOf(s.dal.GetMember, *t)
	}
	return &taskRefDTO{
		ID: t.ID, TypeKey: t.TypeKey, Title: t.Title, Status: t.Status, Priority: t.Priority,
		DueTS:              dueTSWire(t.DueTs),
		DueSoonLeadMinutes: dueSoonLeadMinutesWire(t.DueSoonLeadMinutes),
	}, executor, nil
}

func (s *apiServer) writeReplyCard(w http.ResponseWriter, r *http.Request, c ReplyCard) {
	dto, err := s.replyCardDTOOf(c)
	if err != nil {
		internalError(w, err)
		return
	}
	reader := s.externalReaderOf(r)
	dto.External = s.externalDTOFor(reader, c, dto.Task, dto.TaskExecutor)
	dto.ExternalAnswer = externalAnswerDTOFor(reader, c)
	writeJSON(w, http.StatusOK, dto)
}

func (s *apiServer) writeReplyCardCreateReceipt(w http.ResponseWriter, c ReplyCard, holdNote string) {
	receipt := replyCardCreateReceiptDTO{
		ID:            c.ID,
		ChatMessageID: c.ChatMessageID,
		CreatedTS:     c.CreatedTS,
		Attachments:   attachmentDTOsFromRefs(c.Attachments),
		HoldNote:      holdNote,
	}
	if c.IsExternal {
		receipt.ExternalLink = s.externalCardLink(c)
	}
	writeJSON(w, http.StatusOK, receipt)
}

// The sentence is wire: create_reply_card's hold_note, read by the agent that
// opened the card.
func (s *apiServer) unheldCardNote(c ReplyCard) string {
	if c.TaskID == "" || c.TaskStepID != "" {
		return ""
	}
	when := "When the owner answers"
	if c.IsExternal {
		when = "When the owner confirms its answer"
	}
	note := "This card is about task '" + c.TaskID + "' but holds none of its steps, so that " +
		"task keeps running and will NOT wait for this answer. " + when + ", whoever " +
		"executes the task at that moment is told as well as you"
	_, executor, err := s.cardTaskRef(c)
	if err != nil {
		taskLog("reply card %s: task executor lookup failed for hold_note: %v", c.ID, err)
		return note + "."
	}
	switch executor {
	case "":
		return note + " (nobody executes it right now)."
	case c.FromMember:
		return note + " (right now that is you)."
	default:
		return note + " (right now '" + executor + "')."
	}
}

func (s *apiServer) writeReplyCardTransitionReceipt(w http.ResponseWriter, c ReplyCard) {
	receipt := replyCardReceiptDTO{ID: c.ID, Status: c.Status}
	if c.TaskStepID != "" {
		receipt.TaskID, receipt.StepID = c.TaskID, c.TaskStepID
	}
	if c.Status == replyCardStatusExpired {
		ts := c.ExpiredTS
		receipt.ExpiredTS = &ts
	}
	if c.Status == replyCardStatusAnswered {
		ts := c.AnsweredTS
		receipt.AnsweredTS = &ts
		receipt.Answer = replyCardAnswerDTOOf(c)
	}
	writeJSON(w, http.StatusOK, receipt)
}

// The whole sentence, naming both legal shapes, is how an agent learns the
// contract; do not shorten it to a bare "missing parameter".
const linkedTaskRequiredMsg = "linked_task is required and has no default — say whether " +
	"this ask is about a task. Two legal shapes: send linked_task=null if it is NOT about a " +
	"task (a plain unbound ask), or linked_task={\"task_id\": \"t-...\", \"step_id\": " +
	"\"ts-...\"} to bind the ask to the step it is about, which then holds in waiting_owner " +
	"until you are answered. The server does not infer a binding from the work you hold: a " +
	"guess that missed used to open a card with no waiting_owner hold and tell you nothing."

const linkedTaskStepRequiredMsg = "linked_task.step_id is required: a card bound to a task " +
	"but to no step places no waiting_owner hold, so the task would finish underneath your " +
	"question and the owner's answer would then be rejected for good. Send " +
	"linked_task={\"task_id\": \"t-...\", \"step_id\": \"ts-...\"} naming the step you " +
	"are on, or linked_task=null if this ask is not about a task."

const linkedTaskTaskRequiredMsg = "linked_task.task_id is required: name the task the step " +
	"belongs to, or send linked_task=null if this ask is not about a task."

const aboutTaskMismatchMsg = "about_task_id must name the same task as linked_task: the binding " +
	"already says which task this ask is about. Drop about_task_id, or send linked_task=null to " +
	"name a task without holding a step."

const cardBindNotExecutorRefusal = taskActorRefusal + " — only the task's executor can make one " +
	"of its steps wait on a card. To tell the owner which task this ask is about without holding " +
	"a step, send linked_task=null with about_task_id."

func (s *apiServer) HandleCreateReplyCardApiReplyCardsPost(w http.ResponseWriter, r *http.Request) {
	var body ReplyCardCreateDTO
	sent, ok := decodeJSONBodyPresent(w, r, &body, "kind", "summary", "options")
	if !ok {
		return
	}
	// Presence, not nil: `linked_task: null` is a valid declaration, but the
	// decoded pointer is nil for both null and omitted.
	if !sent["linked_task"] {
		writeError(w, http.StatusBadRequest, linkedTaskRequiredMsg)
		return
	}
	var t, about *Task
	var step *TaskStep
	taskID, stepID := "", ""
	aboutTaskID := trimmedOrEmpty(body.AboutTaskId)
	if link := body.LinkedTask; link != nil {
		taskID = trimString(link.TaskId)
		stepID = trimString(link.StepId)
		if taskID == "" {
			writeError(w, http.StatusBadRequest, linkedTaskTaskRequiredMsg)
			return
		}
		if stepID == "" {
			writeError(w, http.StatusBadRequest, linkedTaskStepRequiredMsg)
			return
		}
		if aboutTaskID != "" && aboutTaskID != taskID {
			writeError(w, http.StatusBadRequest, aboutTaskMismatchMsg)
			return
		}
		var err error
		t, err = s.resolveTask(taskID)
		if err != nil {
			writeResolveError(w, err, "task", taskID)
			return
		}
		if !callerMayDriveTask(s.dal.GetMember, r, *t) {
			writeError(w, http.StatusForbidden, cardBindNotExecutorRefusal)
			return
		}
		if err := cardBindingTaskRefusal(t, taskID); err != nil {
			writeTxError(w, err)
			return
		}
		step, err = s.dal.GetTaskStep(stepID)
		if err != nil {
			internalError(w, err)
			return
		}
		if err := cardBindingStepRefusal(step, taskID, stepID); err != nil {
			writeTxError(w, err)
			return
		}
	} else if aboutTaskID != "" {
		var err error
		about, err = s.dal.GetTask(aboutTaskID)
		if err != nil {
			internalError(w, err)
			return
		}
		if err := cardAboutTaskRefusal(about, aboutTaskID); err != nil {
			writeTxError(w, err)
			return
		}
	}
	card, problem, err := s.openReplyCard(currentActor(r), body, t, step, about, requestTrigger(r))
	if err != nil {
		writeTxError(w, err)
		return
	}
	if problem != "" {
		writeError(w, http.StatusBadRequest, problem)
		return
	}
	s.writeReplyCardCreateReceipt(w, *card, s.unheldCardNote(*card))
}

// cardBindingTaskRefusal and cardBindingStepRefusal run twice: once before the
// body is judged, and again inside the transaction that places the hold, on the
// rows as they stand at the write.
func cardBindingTaskRefusal(t *Task, taskID string) error {
	if t == nil {
		return refuseInTx(http.StatusNotFound, "task '"+taskID+"' not found")
	}
	if t.Status != TaskStatusInProgress && t.Status != TaskStatusWaitingOwner &&
		t.Status != TaskStatusWaitingExternal {
		return refuseInTx(http.StatusConflict,
			"a card can only bind to an in_progress, waiting_owner or waiting_external task (is "+
				t.Status+")")
	}
	return nil
}

// Runs before the body is judged and again inside the write, like the binding
// refusals.
func cardAboutTaskRefusal(t *Task, taskID string) error {
	if t == nil {
		return refuseInTx(http.StatusNotFound, "task '"+taskID+"' not found")
	}
	if TaskIsTerminal(t.Status) {
		return refuseInTx(http.StatusConflict, taskAlreadyClosedRefusal(*t)+
			" — a card about a closed task can no longer be answered")
	}
	return nil
}

func cardBindingStepRefusal(step *TaskStep, taskID, stepID string) error {
	if step == nil || step.TaskID != taskID {
		return refuseInTx(http.StatusNotFound, "step '"+stepID+"' not found")
	}
	if StepIsTerminal(step.Status) {
		return refuseInTx(http.StatusConflict, "step '"+stepID+"' is already "+step.Status)
	}
	if step.Status == StepStatusWaitingExternal {
		return refuseInTx(http.StatusConflict, "step '"+stepID+"' is waiting on the outside world "+
			"(waiting_external) — binding a card to it would drop that wait; bind the card to a "+
			"step that is not waiting")
	}
	return nil
}

// Owner ruling T-3f31 (卡只需要 title+決策): a light row, never the body or the
// full option list.
func (s *apiServer) replyCardListItemOf(reader externalReader, c ReplyCard) (replyCardListItemDTO, error) {
	dto := replyCardListItemDTO{
		ID:        c.ID,
		From:      c.FromMember,
		Kind:      c.Kind,
		Summary:   c.Summary,
		Status:    c.Status,
		CreatedTS: c.CreatedTS,
		Secret:    replyCardSecretDTOOf(c),

		ExternalAnswer: externalAnswerBriefDTOFor(reader, c),
	}
	if c.Status == replyCardStatusExpired {
		ts := c.ExpiredTS
		dto.ExpiredTS = &ts
	}
	if c.Status == replyCardStatusAnswered {
		ts := c.AnsweredTS
		dto.AnsweredTS = &ts
	}
	if ownerWroteAnswer(c) {
		dto.Answer = &replyCardAnswerBriefDTO{
			OptionIdxs:   c.AnswerOptionIdxs,
			Options:      replyCardOptionWording(c, c.AnswerOptionIdxs),
			Text:         replyCardAnswerPreview(c.AnswerText),
			ReplyExcerpt: replyCardAnswerPreview(c.AnswerReplyExcerpt),
			Attachments:  len(c.AnswerAttachments),
			AnsweredVia:  c.AnsweredVia,
		}
	}
	dto.SnoozedUntilTS = replyCardSnoozedUntil(c, nowSecs())
	ref, executor, err := s.cardTaskRef(c)
	dto.Task, dto.TaskExecutor = ref, executor
	dto.External = s.externalDTOFor(reader, c, ref, executor)
	return dto, err
}

func replyCardAnswerPreview(text string) string {
	if len([]rune(text)) > replyCardAnswerTextPreview {
		return string([]rune(text)[:replyCardAnswerTextPreview]) + "…"
	}
	return text
}

func replyCardOptionWording(c ReplyCard, idxs []int) []string {
	out := []string{}
	for _, i := range idxs {
		if i >= 0 && i < len(c.Options) {
			out = append(out, c.Options[i].Text)
		}
	}
	return out
}

// Owner ruling 2026-09-07: one shape only, the light row (no ?view=full).
// ?status=expired is also the ocagent drain's offline-expiry catch-up.
func (s *apiServer) HandleListReplyCardsApiReplyCardsGet(w http.ResponseWriter, r *http.Request, params HandleListReplyCardsApiReplyCardsGetParams) {
	status := trimmedOrEmpty(params.Status)
	if status == "" {
		status = replyCardStatusWaiting
	}
	if status != replyCardStatusWaiting && status != replyCardStatusAnswered &&
		status != replyCardStatusExpired {
		writeError(w, http.StatusBadRequest,
			"status must be 'waiting', 'answered' or 'expired'")
		return
	}
	externalOnly := trimmedOrEmpty(params.External) == "true"
	var pane []ReplyCard
	var err error
	if externalOnly {
		pane, err = s.externalPane(status)
	} else {
		pane, err = s.replyCardPane(status, nowSecs())
	}
	if err != nil {
		internalError(w, err)
		return
	}
	if openedBy := trimmedOrEmpty(params.OpenedBy); openedBy != "" {
		kept := []ReplyCard{}
		for _, c := range pane {
			if c.FromMember == openedBy {
				kept = append(kept, c)
			}
		}
		pane = kept
	}
	if beforeID := trimmedOrEmpty(params.BeforeId); externalOnly && beforeID != "" {
		rest, found := replyCardsAfter(pane, beforeID)
		if !found {
			writeError(w, http.StatusNotFound, "before_id '"+beforeID+"' is not in this pane")
			return
		}
		pane = rest
	}
	if params.Limit != nil && *params.Limit > 0 && *params.Limit < len(pane) {
		pane = pane[:*params.Limit]
	}
	reader := s.externalReaderOf(r)
	out := []replyCardListItemDTO{}
	for _, c := range pane {
		dto, err := s.replyCardListItemOf(reader, c)
		if err != nil {
			internalError(w, err)
			return
		}
		out = append(out, dto)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) HandleReplyCardCountApiReplyCardsCountGet(w http.ResponseWriter, r *http.Request) {
	now := nowSecs()
	cards, err := s.dal.ListReplyCardsWaitingOrSettledSince(replyCardRecentSince(now))
	if err != nil {
		internalError(w, err)
		return
	}
	dto := replyCardCountDTO{}
	for _, c := range cards {
		switch {
		case c.Status == replyCardStatusAnswered:
			dto.Answered++
			continue
		case c.Status == replyCardStatusExpired:
			dto.Expired++
			continue
		case !waitsOnOwner(c):
			continue
		}
		until := replyCardSnoozedUntil(c, now)
		if until == nil {
			dto.Waiting++
			continue
		}
		if dto.WaitingNextChangeTS == nil || *until < *dto.WaitingNextChangeTS {
			dto.WaitingNextChangeTS = until
		}
	}
	writeJSON(w, http.StatusOK, dto)
}

func (s *apiServer) HandleGetReplyCardApiReplyCardsCardIdGet(w http.ResponseWriter, r *http.Request, cardId string) {
	card, err := s.dal.GetReplyCard(cardId)
	if err != nil {
		internalError(w, err)
		return
	}
	if card == nil {
		writeError(w, http.StatusNotFound, "reply card '"+cardId+"' not found")
		return
	}
	s.writeReplyCard(w, r, *card)
}

// ownerWords is what the owner writes on a card beside picking options: a whole
// answer, or an addition to an outside answer the owner confirms.
type ownerWords struct {
	text     string
	excerpt  string
	resolved []resolvedAttachment
	refs     []any
	fresh    []ChatAttachment
}

// empty ignores the excerpt, which is never an answer on its own.
func (o ownerWords) empty() bool {
	return o.text == "" && len(o.refs) == 0
}

func (s *apiServer) ownerWordsOf(
	text *string, attachments *[]ChatAttachmentInputDTO, excerpt *string,
) (words ownerWords, status int, problem string) {
	var inputs []ChatAttachmentInputDTO
	if attachments != nil {
		inputs = *attachments
	}
	if len(inputs) > chatAttachmentsMaxCount {
		return ownerWords{}, http.StatusBadRequest, "an answer may carry at most 10 attachments"
	}
	for _, a := range inputs {
		if strOrEmpty(a.DataB64) != "" {
			return ownerWords{}, http.StatusBadRequest, replyCardAnswerInlineAttachmentMsg
		}
	}
	words.resolved, status, problem = s.resolveChatAttachmentInputs(inputs)
	if problem != "" {
		return ownerWords{}, status, problem
	}
	words.text = trimmedOrEmpty(text)
	// ⚠️ Not checked against the card's text: a selection of the rendered card
	// need not appear verbatim in its raw markdown.
	words.excerpt = trimmedOrEmpty(excerpt)
	if n := utf8.RuneCountInString(words.excerpt); n > chatReplyExcerptMaxChars {
		return ownerWords{}, http.StatusBadRequest,
			fmt.Sprintf(replyCardExcerptTooLongMsg, n, chatReplyExcerptMaxChars)
	}
	words.refs, words.fresh = pendingAttachments(words.resolved)
	return words, 0, ""
}

// putOwnerWords runs in the settling transaction, so a file deleted since
// ownerWordsOf found it is refused.
func (s *apiServer) putOwnerWords(cur *ReplyCard, words ownerWords) error {
	if err := s.referencedAttachmentsGone(words.resolved); err != nil {
		return err
	}
	cur.AnswerText = words.text
	cur.AnswerReplyExcerpt = words.excerpt
	cur.AnswerAttachments = words.refs
	return nil
}

func (s *apiServer) applyReplyCardAnswer(w http.ResponseWriter, r *http.Request, card ReplyCard, gate replyCardGate) {
	var body ReplyCardAnswerPostDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	settled, err := s.answerReplyCard(card, body, "", gate, requestTrigger(r))
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.writeReplyCardTransitionReceipt(w, settled)
}

// answerReplyCard judges, stores and announces the owner's answer. via names the
// AI tool it came through, "" for one given in OffiCraft.
func (s *apiServer) answerReplyCard(
	card ReplyCard, body ReplyCardAnswerPostDTO, via string, gate replyCardGate, trigger string,
) (ReplyCard, error) {
	refuse := func(msg string) (ReplyCard, error) {
		return ReplyCard{}, refuseInTx(http.StatusBadRequest, msg)
	}
	var optionIdxs []int
	if body.OptionIdxs != nil {
		optionIdxs = normalizeAnswerOptionIdxs(*body.OptionIdxs)
	}
	for _, idx := range optionIdxs {
		if idx < 0 || idx >= len(card.Options) {
			return refuse("option_idxs out of range")
		}
	}
	if card.SelectMode != replyCardSelectModeMulti && len(optionIdxs) > 1 {
		return refuse("this card is single-select: option_idxs may carry at most one index")
	}
	words, status, problem := s.ownerWordsOf(body.Text, body.Attachments, body.ReplyExcerpt)
	if problem != "" {
		return ReplyCard{}, refuseInTx(status, problem)
	}
	if len(optionIdxs) == 0 && words.empty() {
		return refuse("answer must carry an option, text, or an attachment")
	}
	now := nowSecs()
	settled, rel, err := s.settleReplyCard(card.ID, now, words.fresh, func(cur *ReplyCard, getTask func(string) (*Task, error)) error {
		if err := gate(*cur, getTask); err != nil {
			return err
		}
		if err := s.putOwnerWords(cur, words); err != nil {
			return err
		}
		cur.Status = replyCardStatusAnswered
		cur.AnsweredTS = now
		cur.AnswerOptionIdxs = optionIdxs
		// Members now read only the owner's answer in place of a confirmed outside one.
		cur.ExternalConfirmed = false
		cur.AnsweredVia = via
		return nil
	})
	if err != nil {
		return ReplyCard{}, err
	}
	s.publishReplyCard(settled, trigger)
	s.announceCardHoldRelease(rel, trigger)
	return settled, nil
}

// replyCardGate refuses a transition from the card (and, through getTask, its
// task) as they stand. Each route runs it before judging the body and again
// inside the settling transaction.
type replyCardGate func(card ReplyCard, getTask func(string) (*Task, error)) error

// settleReplyCard re-reads the card inside the transaction and hands it to
// settle, which refuses or mutates it. A card that was waiting releases its
// step's hold in the same transaction; card, step and task commit together and
// are announced by the caller after it returns — a card committed alone cannot
// heal (a retried POST 409s, a PUT skips the release) and strands the step and
// task in waiting_owner.
func (s *apiServer) settleReplyCard(
	cardID string, now float64, atts []ChatAttachment,
	settle func(cur *ReplyCard, getTask func(string) (*Task, error)) error,
) (ReplyCard, cardHoldRelease, error) {
	return s.settleReplyCardOn(cardID, now, atts,
		func(_ *writeTx, cur *ReplyCard, getTask func(string) (*Task, error)) error {
			return settle(cur, getTask)
		})
}

// settleReplyCardOn is settleReplyCard for a settle that writes more than the
// card (a secret card's ciphertext), in the same transaction.
func (s *apiServer) settleReplyCardOn(
	cardID string, now float64, atts []ChatAttachment,
	settle func(tx *writeTx, cur *ReplyCard, getTask func(string) (*Task, error)) error,
) (ReplyCard, cardHoldRelease, error) {
	var settled ReplyCard
	var rel cardHoldRelease
	err := s.dal.inTx(func(tx *writeTx) error {
		cur, err := getReplyCardOn(tx, cardID)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "reply card '"+cardID+"' not found")
		}
		before := *cur
		wasWaiting := cur.Status == replyCardStatusWaiting
		if err := settle(tx, cur, func(id string) (*Task, error) { return getTaskOn(tx, id) }); err != nil {
			return err
		}
		rel = cardHoldRelease{}
		if wasWaiting {
			if rel, err = planCardHoldReleaseOn(tx, *cur, now); err != nil {
				return err
			}
		}
		if wasSettledByAnswer(*cur) && cur.ExternalAnsweredTS > 0 && !cur.ExternalConfirmed {
			dropExternalAnswer(cur)
		}
		settled = *cur
		if err := putReplyCardWithStepAndTaskOn(tx, *cur, atts, rel.step, rel.task); err != nil {
			return err
		}
		_, err = collectOrphanBlobs(tx, droppedExternalFiles(before, *cur))
		return err
	})
	return settled, rel, err
}

type sqlReader interface {
	sqlRowQuerier
	sqlQuerier
}

// Computes only: settleReplyCard writes and the caller announces.
func planCardHoldReleaseOn(q sqlReader, card ReplyCard, now float64) (cardHoldRelease, error) {
	var rel cardHoldRelease
	if card.TaskID == "" || card.TaskStepID == "" {
		return rel, nil
	}
	t, err := getTaskOn(q, card.TaskID)
	if err != nil {
		return rel, err
	}
	if t != nil && TaskIsTerminal(t.Status) {
		return rel, nil
	}
	if card.TaskStepID != "" {
		step, err := getTaskStepOn(q, card.TaskStepID)
		if err != nil {
			return rel, err
		}
		if stepWaitsOnCard(step, card) {
			step.Status = StepStatusInProgress
			step.WaitingReason = ""
			rel.step = step
		}
	}
	if t == nil {
		return rel, nil
	}
	steps, err := listTaskStepsOn(q, t.ID)
	if err != nil {
		return rel, err
	}
	if rel.step != nil {
		for i := range steps {
			if steps[i].ID == rel.step.ID {
				steps[i] = *rel.step
			}
		}
	}
	rel.arrivedReadyForDone = rederiveTask(t, steps, now)
	rel.task = t
	return rel, nil
}

type cardHoldRelease struct {
	step                *TaskStep
	task                *Task
	arrivedReadyForDone bool
}

func (s *apiServer) announceCardHoldRelease(rel cardHoldRelease, trigger string) {
	if rel.task == nil {
		return
	}
	s.announceDerivedTask(*rel.task, rel.arrivedReadyForDone, trigger)
}

// The one implementation behind every server-side expiry.
func (s *apiServer) expireWaitingCards(pick func(ReplyCard) bool, now float64, trigger string) (int, error) {
	cards, err := s.dal.ListWaitingReplyCards()
	if err != nil {
		return 0, err
	}
	n := 0
	for _, c := range cards {
		if !pick(c) {
			continue
		}
		settled, rel, err := s.settleReplyCard(c.ID, now, nil, func(cur *ReplyCard, _ func(string) (*Task, error)) error {
			if cur.Status != replyCardStatusWaiting {
				return errReplyCardSettledMeanwhile
			}
			cur.Status = replyCardStatusExpired
			cur.ExpiredTS = now
			return nil
		})
		if errors.Is(err, errReplyCardSettledMeanwhile) {
			continue
		}
		if err != nil {
			return n, err
		}
		s.publishReplyCard(settled, trigger)
		s.announceCardHoldRelease(rel, trigger)
		n++
	}
	return n, nil
}

var errReplyCardSettledMeanwhile = errors.New("reply card no longer waiting")

type expiredReplyCard struct {
	card ReplyCard
	rel  cardHoldRelease
}

// expireWaitingCardsOfTaskOn is the task sweep for a caller whose own writes
// share the transaction: the expiries and their hold releases commit or roll back
// with them, and the caller announces them after commit
// (announceExpiredReplyCards).
func expireWaitingCardsOfTaskOn(tx *writeTx, taskID string, now float64) ([]expiredReplyCard, error) {
	cards, err := listWaitingReplyCardsOfTaskOn(tx, taskID)
	if err != nil {
		return nil, err
	}
	out := make([]expiredReplyCard, 0, len(cards))
	for _, c := range cards {
		// A card that names the task without holding a step asks about the task,
		// not about the leaving executor's work: it stays for whoever executes next.
		if c.TaskStepID == "" {
			continue
		}
		c.Status = replyCardStatusExpired
		c.ExpiredTS = now
		rel, err := planCardHoldReleaseOn(tx, c, now)
		if err != nil {
			return nil, err
		}
		if err := putReplyCardWithStepAndTaskOn(tx, c, nil, rel.step, rel.task); err != nil {
			return nil, err
		}
		out = append(out, expiredReplyCard{card: c, rel: rel})
	}
	return out, nil
}

func (s *apiServer) announceExpiredReplyCards(cards []expiredReplyCard, trigger string) {
	for _, e := range cards {
		s.publishReplyCard(e.card, trigger)
		s.announceCardHoldRelease(e.rel, trigger)
	}
}

func (s *apiServer) expireWaitingCardsForTask(taskID string, now float64, trigger string) (int, error) {
	if taskID == "" {
		return 0, errors.New("expireWaitingCardsForTask: blank task id")
	}
	return s.expireWaitingCards(func(c ReplyCard) bool {
		return c.TaskID == taskID
	}, now, trigger)
}

func (s *apiServer) expireWaitingCardsByAuthor(memberID string, now float64, trigger string) (int, error) {
	if memberID == "" {
		return 0, errors.New("expireWaitingCardsFromMember: blank member id")
	}
	return s.expireWaitingCards(func(c ReplyCard) bool {
		return c.FromMember == memberID
	}, now, trigger)
}

// Retires waiting cards whose task is already terminal or gone: orphans
// minted before the lifecycle sweeps existed.
func (s *apiServer) reconcileOrphanReplyCardsOnBoot() (int, error) {
	cards, err := s.dal.ListWaitingReplyCards()
	if err != nil {
		return 0, err
	}
	orphanTaskIDs := map[string]bool{}
	for _, c := range cards {
		if c.TaskID == "" || orphanTaskIDs[c.TaskID] {
			continue
		}
		t, err := s.dal.GetTask(c.TaskID)
		if err != nil {
			return 0, err
		}
		if t == nil || TaskIsTerminal(t.Status) {
			orphanTaskIDs[c.TaskID] = true
		}
	}
	return s.expireWaitingCards(func(c ReplyCard) bool {
		return c.TaskID != "" && orphanTaskIDs[c.TaskID]
	}, nowSecs(), "boot-reconcile")
}

func (s *apiServer) HandleAnswerReplyCardApiReplyCardsCardIdAnswerPost(w http.ResponseWriter, r *http.Request, cardId string) {
	card, err := s.dal.GetReplyCard(cardId)
	if err != nil {
		internalError(w, err)
		return
	}
	if card == nil {
		writeError(w, http.StatusNotFound, "reply card '"+cardId+"' not found")
		return
	}
	if err := firstAnswerGate(*card, s.dal.GetTask); err != nil {
		writeTxError(w, err)
		return
	}
	s.applyReplyCardAnswer(w, r, *card, firstAnswerGate)
}

func firstAnswerGate(card ReplyCard, getTask func(string) (*Task, error)) error {
	if card.Status == replyCardStatusExpired {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' is expired — a terminal state; the member opens a new card if the question still matters")
	}
	if card.SecretProvidedTS > 0 {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' already holds the value "+secretProviderOf(card)+" provided — it takes no answer")
	}
	if card.Status != replyCardStatusWaiting {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' is already answered — revise it via PUT (Change my decision)")
	}
	return cardTaskOpenGate(card, getTask)
}

func cardTaskOpenGate(card ReplyCard, getTask func(string) (*Task, error)) error {
	if card.TaskID == "" {
		return nil
	}
	t, err := getTask(card.TaskID)
	if err != nil {
		return err
	}
	if t != nil && TaskIsTerminal(t.Status) {
		return refuseInTx(http.StatusConflict,
			"task '"+card.TaskID+"' is already closed ("+t.Status+") — this card is orphaned and can no longer be answered")
	}
	return nil
}

func (s *apiServer) HandleReanswerReplyCardApiReplyCardsCardIdAnswerPut(w http.ResponseWriter, r *http.Request, cardId string) {
	card, err := s.dal.GetReplyCard(cardId)
	if err != nil {
		internalError(w, err)
		return
	}
	if card == nil {
		writeError(w, http.StatusNotFound, "reply card '"+cardId+"' not found")
		return
	}
	if err := reanswerGate(*card, nil); err != nil {
		writeTxError(w, err)
		return
	}
	s.applyReplyCardAnswer(w, r, *card, reanswerGate)
}

func reanswerGate(card ReplyCard, _ func(string) (*Task, error)) error {
	if card.Status == replyCardStatusExpired {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' is expired — a terminal state; it cannot be re-decided")
	}
	if card.Status != replyCardStatusAnswered {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' is not answered yet — answer it via POST")
	}
	if card.SecretProvidedTS > 0 {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' holds a value "+secretProviderOf(card)+" provided — it has no answer to re-decide")
	}
	return nil
}

const expireNotYourCardMsg = "only the card's own author (or the owner / an admin) may mark it expired"

// The expire route's floor is principalAgent (routes.go); this per-card author
// check (owner ruling T-1b88) is what keeps other agents out.
func (s *apiServer) callerMayExpireCard(r *http.Request, card ReplyCard) bool {
	if principalAtLeast(s.principalOfRequest(r), principalAdminAgent) {
		return true
	}
	return currentActor(r) == card.FromMember
}

func (s *apiServer) HandleExpireReplyCardApiReplyCardsCardIdExpirePost(w http.ResponseWriter, r *http.Request, cardId string) {
	card, err := s.dal.GetReplyCard(cardId)
	if err != nil {
		internalError(w, err)
		return
	}
	if card == nil {
		writeError(w, http.StatusNotFound, "reply card '"+cardId+"' not found")
		return
	}
	if !s.callerMayExpireCard(r, *card) {
		writeError(w, http.StatusForbidden, expireNotYourCardMsg)
		return
	}
	if err := expireGate(*card); err != nil {
		writeTxError(w, err)
		return
	}
	now := nowSecs()
	// An owner's or admin's expire records the time with no reason: the refusal says only when.
	destroyReason := ""
	if currentActor(r) == card.FromMember {
		destroyReason = secretDestroyedAuthorExpired
	}
	retainedDestroyed := false
	settled, rel, err := s.settleReplyCardOn(card.ID, now, nil, func(tx *writeTx, cur *ReplyCard, _ func(string) (*Task, error)) error {
		if err := expireGate(*cur); err != nil {
			return err
		}
		if cur.Status != replyCardStatusWaiting {
			retainedDestroyed = cur.SecretRetrievedTS > 0
			if secretCardPastDeadline(*cur, now) {
				return destroySecretCardValueOn(tx, cur, now, deadlineDestroyReason(*cur))
			}
			return destroySecretCardValueOn(tx, cur, now, destroyReason)
		}
		cur.Status = replyCardStatusExpired
		cur.ExpiredTS = now
		return nil
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	if retainedDestroyed {
		s.publishReplyCardToOwnerOnly(settled, requestTrigger(r))
	} else {
		s.publishReplyCard(settled, requestTrigger(r))
		s.announceCardHoldRelease(rel, requestTrigger(r))
	}
	s.writeReplyCardTransitionReceipt(w, settled)
}

// Past the waiting card, the route also ends a secret card's live value:
// provided and unretrieved, or inside the retention after its first retrieval.
func expireGate(card ReplyCard) error {
	if card.Status == replyCardStatusWaiting || secretCardValueIsLive(card) {
		return nil
	}
	return refuseInTx(http.StatusConflict,
		"reply card '"+card.ID+"' is already "+card.Status+" — only a waiting card can expire")
}

const replyCardSnoozeMaxAheadSecs = 90 * 24 * 60 * 60

const replyCardSnoozeWindowMsg = "snoozed_until_ts must be later than now and at most 90 days " +
	"(7776000 seconds) ahead, in epoch seconds; send null to bring the card back now"

func (s *apiServer) HandleSnoozeReplyCardApiReplyCardsCardIdSnoozePut(w http.ResponseWriter, r *http.Request, cardId string) {
	card, err := s.dal.GetReplyCard(cardId)
	if err != nil {
		internalError(w, err)
		return
	}
	if card == nil {
		writeError(w, http.StatusNotFound, "reply card '"+cardId+"' not found")
		return
	}
	if err := snoozeGate(*card); err != nil {
		writeTxError(w, err)
		return
	}
	var body HandleSnoozeReplyCardApiReplyCardsCardIdSnoozePutJSONRequestBody
	if !decodeJSONBodyRequired(w, r, &body, "snoozed_until_ts") {
		return
	}
	now := nowSecs()
	until := 0.0
	if body.SnoozedUntilTs != nil {
		until = *body.SnoozedUntilTs
		if until <= now || until > now+replyCardSnoozeMaxAheadSecs {
			writeError(w, http.StatusUnprocessableEntity, replyCardSnoozeWindowMsg)
			return
		}
	}
	var saved ReplyCard
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := getReplyCardOn(tx, cardId)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "reply card '"+cardId+"' not found")
		}
		if err := snoozeGate(*cur); err != nil {
			return err
		}
		cur.SnoozedUntilTS = until
		saved = *cur
		return putReplyCardOn(tx, *cur)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishReplyCardToOwnerOnly(saved, requestTrigger(r))
	writeJSON(w, http.StatusOK, replyCardSnoozeReceiptDTO{
		ID:             saved.ID,
		SnoozedUntilTS: replyCardSnoozedUntil(saved, now),
	})
}

func snoozeGate(card ReplyCard) error {
	if card.Status != replyCardStatusWaiting {
		return refuseInTx(http.StatusConflict,
			"reply card '"+card.ID+"' is already "+card.Status+" — only a waiting card can be snoozed")
	}
	return nil
}
