package main

import "errors"

// runReminderTick sends every reminder whose time has come. A task without an
// executor keeps its reminder until someone holds the task.
func (s *apiServer) runReminderTick(now float64) {
	due, err := s.dal.ListRemindersDue(now)
	if err != nil {
		schedLog("reminders: listing failed: %v", err)
		return
	}
	for _, m := range due {
		if err := s.deliverReminder(m.ID, now); err != nil {
			schedLog("reminder %s: delivery failed: %v", m.ID, err)
		}
	}
}

// deliverReminder writes the chat message and removes the row in one
// transaction, so a reminder is never sent twice or lost.
func (s *apiServer) deliverReminder(id string, now float64) error {
	var msg *ChatMessage
	err := s.dal.inTx(func(tx *writeTx) error {
		m, err := getReminderOn(tx, id)
		// Changed or cancelled since the tick listed it.
		if err != nil || m == nil || m.RemindTS > now {
			return err
		}
		recipient := m.MemberID
		var task *Task
		if m.TaskID != "" {
			if task, err = getTaskOn(tx, m.TaskID); err != nil || task == nil {
				return err
			}
			recipient = actingExecutorOf(membersOn(tx), *task)
		}
		if recipient == "" {
			return nil
		}
		if _, err := resolveChatRecipientOn(tx, recipient); err != nil {
			if errors.Is(err, errNotFound) {
				return nil
			}
			return err
		}
		heading, err := reminderHeadingOn(tx, *m, task, recipient)
		if err != nil {
			return err
		}
		meta := map[string]any{"reminder": map[string]any{"reminder_id": m.ID}}
		if task != nil {
			meta["task_id"], meta["task_title"], meta["task_type"] = task.ID, task.Title, task.TypeKey
		}
		msg = &ChatMessage{
			ID: "c-" + newHexID(12), Sender: "remind:" + m.ID, Recipient: recipient,
			Body: heading + "\n\n" + m.Body, TS: now, Meta: meta,
		}
		if err := putChatOn(tx, *msg); err != nil {
			return err
		}
		return deleteReminderOn(tx, m.ID)
	})
	if err != nil || msg == nil {
		return err
	}
	s.publishTimedChat(*msg)
	s.publishReminders(triggerServer)
	return nil
}

func reminderHeadingOn(q sqlRowQuerier, m Reminder, task *Task, recipient string) (string, error) {
	at := " at " + resumeDisplayTime(m.CreatedTS)[:len("2006-01-02 15:04")] + ":"
	if task == nil && m.CreatedBy == recipient {
		return "Reminder you set" + at, nil
	}
	setBy := "you"
	switch m.CreatedBy {
	case recipient:
	case wireOwnerID:
		setBy = "the Owner"
	default:
		author, err := getMemberOn(q, m.CreatedBy)
		if err != nil {
			return "", err
		}
		name := ""
		if author != nil {
			name = author.Name
		}
		setBy = resumeNamed(name, m.CreatedBy)
	}
	if task == nil {
		return "Reminder set by " + setBy + at, nil
	}
	return "Reminder for task " + task.ID + " " + resumeQuote(task.Title) + ", set by " + setBy + at, nil
}
