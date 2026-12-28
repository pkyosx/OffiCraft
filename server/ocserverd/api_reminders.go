package main

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"unicode/utf8"
)

const reminderActorRefusal = "a member may only touch its own reminders and those of tasks it executes"

func nilIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func newReminderDTO(m Reminder, recipient string, task *Task) ReminderDTO {
	dto := ReminderDTO{
		Id: m.ID, MemberId: nilIfEmpty(m.MemberID), TaskId: nilIfEmpty(m.TaskID), Body: m.Body,
		RecipientId: nilIfEmpty(recipient), RemindTs: m.RemindTS, CreatedBy: m.CreatedBy, CreatedTs: m.CreatedTS,
	}
	if task != nil {
		dto.TaskTitle = &task.Title
	}
	return dto
}

func (s *apiServer) publishReminders(trigger string) {
	s.hub.Publish("reminder", "patch", "reminder", wireOwnerID, nil, audienceOwnerOnly(), trigger)
}

func (s *apiServer) HandleListRemindersApiRemindersGet(w http.ResponseWriter, r *http.Request, params HandleListRemindersApiRemindersGetParams) {
	c, err := taskCallerOf(s.dal.GetMember, r)
	if err != nil {
		internalError(w, err)
		return
	}
	recipientID := trimmedOrEmpty(params.RecipientId)
	if recipientID != "" && recipientID != c.actorID && !c.isAdminCapable() {
		writeError(w, http.StatusForbidden, reminderActorRefusal)
		return
	}
	var taskIDs []string
	if params.TaskIds != nil {
		taskIDs = *params.TaskIds
	}
	if recipientID == "" && len(taskIDs) == 0 && !c.isAdminCapable() {
		recipientID = c.actorID
	}
	all, err := s.dal.ListReminders()
	if err != nil {
		internalError(w, err)
		return
	}
	out := []ReminderDTO{}
	for _, m := range all {
		if len(taskIDs) > 0 && (m.TaskID == "" || !slices.Contains(taskIDs, m.TaskID)) {
			continue
		}
		recipient, task, err := reminderRecipient(s.dal.GetTask, s.dal.GetMember, m)
		if err != nil {
			internalError(w, err)
			return
		}
		if recipientID != "" && recipient != recipientID {
			continue
		}
		out = append(out, newReminderDTO(m, recipient, task))
	}
	writeJSON(w, http.StatusOK, ReminderListDTO{Reminders: out})
}

const resumeRemindersN = 10

type resumeReminder struct {
	ID               string
	TaskID           string
	SetBy            string
	SetByName        string
	AtDisplay        string
	TimeLeft         string
	Body             string
	BodyOmittedChars int
}

func (s *apiServer) resumeRemindersFor(actor string, names map[string]string, now float64) ([]resumeReminder, int, error) {
	if actor == "" {
		return nil, 0, nil
	}
	all, err := s.dal.ListReminders()
	if err != nil {
		return nil, 0, err
	}
	var out []resumeReminder
	total := 0
	for _, m := range all {
		recipient, _, err := reminderRecipient(s.dal.GetTask, s.dal.GetMember, m)
		if err != nil {
			return nil, 0, err
		}
		if recipient != actor {
			continue
		}
		if total++; total > resumeRemindersN {
			continue
		}
		r := resumeReminder{
			ID: m.ID, TaskID: m.TaskID, SetBy: m.CreatedBy, SetByName: resumeDisplayName(m.CreatedBy, names),
			AtDisplay: resumeDisplayTime(m.RemindTS), TimeLeft: reminderTimeLeft(m.RemindTS - now), Body: m.Body,
		}
		if body := []rune(m.Body); len(body) > resumeChatOtherPreview {
			r.BodyOmittedChars = len(body) - resumeChatOtherPreview
			r.Body = string(body[:resumeChatOtherPreview]) + "…"
		}
		out = append(out, r)
	}
	return out, total, nil
}

// reminderTimeLeft names the two largest units, rounded down.
func reminderTimeLeft(secs float64) string {
	minutes := int(secs / 60)
	switch days, hours := minutes/(24*60), minutes/60; {
	case minutes < 1:
		return "due now"
	case days > 0:
		return fmt.Sprintf("in %d d %d h", days, hours%24)
	case hours > 0:
		return fmt.Sprintf("in %d h %d min", hours, minutes%60)
	}
	return fmt.Sprintf("in %d min", minutes)
}

func reminderRefusal(m Reminder, now float64) error {
	if err := ValidateScheduledMessageBody(m.Body); err != nil {
		return refuseInTx(http.StatusUnprocessableEntity, err.Error())
	}
	if n := utf8.RuneCountInString(m.Body); n > chatBodyMaxChars {
		return refuseInTx(http.StatusUnprocessableEntity, "body is "+strconv.Itoa(n)+
			" chars, over the "+strconv.Itoa(chatBodyMaxChars)+"-char limit")
	}
	if m.RemindTS <= now {
		return refuseInTx(http.StatusUnprocessableEntity, "remind_ts must be in the future")
	}
	return nil
}

func (s *apiServer) HandleCreateReminderApiRemindersPost(w http.ResponseWriter, r *http.Request) {
	var body ReminderCreateDTO
	if !decodeJSONBodyRequired(w, r, &body, "body", "remind_ts") {
		return
	}
	now := nowSecs()
	m := Reminder{
		ID: "rm-" + newHexID(12), MemberID: trimmedOrEmpty(body.MemberId), TaskID: trimmedOrEmpty(body.TaskId),
		Body: body.Body, RemindTS: body.RemindTs, CreatedBy: currentActor(r), CreatedTS: now,
	}
	if m.MemberID != "" && m.TaskID != "" {
		writeError(w, http.StatusUnprocessableEntity, "send at most one of member_id and task_id")
		return
	}
	if m.MemberID == "" && m.TaskID == "" {
		if m.CreatedBy == wireOwnerID {
			writeError(w, http.StatusUnprocessableEntity, "the owner must send member_id or task_id")
			return
		}
		m.MemberID = m.CreatedBy
	}
	if err := reminderRefusal(m, now); err != nil {
		writeTxError(w, err)
		return
	}
	var recipient string
	var task *Task
	err := s.dal.inTx(func(tx *writeTx) error {
		err := reminderTargetRefusalOn(tx, r, m)
		if err != nil {
			return err
		}
		if recipient, task, err = reminderRecipient(tasksOn(tx), membersOn(tx), m); err != nil {
			return err
		}
		return insertReminderOn(tx, m)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishReminders(requestTrigger(r))
	writeJSON(w, http.StatusOK, newReminderDTO(m, recipient, task))
}

// reminderTargetRefusalOn refuses a caller who may not touch reminders of this
// member or task, and a target that is gone or closed.
func reminderTargetRefusalOn(tx *writeTx, r *http.Request, m Reminder) error {
	if m.TaskID != "" {
		_, err := openTaskToDriveOn(tx, r, m.TaskID)
		return err
	}
	c, err := taskCallerOf(membersOn(tx), r)
	if err != nil {
		return err
	}
	if m.MemberID != c.actorID && !c.isAdminCapable() {
		return refuseInTx(http.StatusForbidden, reminderActorRefusal)
	}
	_, err = resolveChatRecipientOn(tx, m.MemberID)
	if errors.Is(err, errNotFound) || m.MemberID == wireOwnerID {
		return refuseInTx(http.StatusNotFound, "member '"+m.MemberID+"' not found")
	}
	return err
}

func reminderToChangeOn(tx *writeTx, r *http.Request, id string) (*Reminder, error) {
	m, err := getReminderOn(tx, id)
	if err != nil {
		return nil, err
	}
	if m == nil {
		return nil, refuseInTx(http.StatusNotFound, "reminder '"+id+"' not found: it was sent, cancelled or never existed")
	}
	return m, reminderTargetRefusalOn(tx, r, *m)
}

func (s *apiServer) HandleUpdateReminderApiRemindersReminderIdPatch(w http.ResponseWriter, r *http.Request, reminderId string) {
	var body ReminderUpdateDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	var saved Reminder
	var recipient string
	var task *Task
	err := s.dal.inTx(func(tx *writeTx) error {
		m, err := reminderToChangeOn(tx, r, reminderId)
		if err != nil {
			return err
		}
		if body.Body != nil {
			m.Body = *body.Body
		}
		if body.RemindTs != nil {
			m.RemindTS = *body.RemindTs
		}
		if err := reminderRefusal(*m, nowSecs()); err != nil {
			return err
		}
		if recipient, task, err = reminderRecipient(tasksOn(tx), membersOn(tx), *m); err != nil {
			return err
		}
		saved = *m
		return updateReminderOn(tx, *m)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishReminders(requestTrigger(r))
	writeJSON(w, http.StatusOK, newReminderDTO(saved, recipient, task))
}

func (s *apiServer) HandleDeleteReminderApiRemindersReminderIdDelete(w http.ResponseWriter, r *http.Request, reminderId string) {
	err := s.dal.inTx(func(tx *writeTx) error {
		m, err := reminderToChangeOn(tx, r, reminderId)
		if err != nil {
			return err
		}
		return deleteReminderOn(tx, m.ID)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishReminders(requestTrigger(r))
	writeJSON(w, http.StatusOK, ReminderDeleteReceiptDTO{Id: reminderId, Deleted: true})
}
