package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

func taskLog(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "[task] "+format+"\n", args...)
}

func (s *apiServer) publishTask(t Task, trigger string) {
	// Audience is the executor (plus the owner cockpit) only — never the creator
	// or dependents (owner ruling rc-0994e949872e option ①; creators pull via
	// list_tasks). Do not add an "important events only" fan: option ② was rejected.
	s.publishTaskTo(t.ID, t.Status, t.Priority, audienceMembers(t.ExecutorID), trigger)
}

func (s *apiServer) publishTaskTo(id, status, priority string, audience Audience, trigger string) {
	s.hub.Publish("task", "patch", "task", wireOwnerID+"::"+id,
		map[string]any{"id": id, "status": status, "priority": priority}, audience, trigger)
}

type dispatchSpec struct {
	Runtime string
	Model   string
	Effort  string
	Machine string
}

// inheritDispatchSpec fills the fields a 發包 left unset; an explicit field
// always wins. Two cases, not a priority order (owner ruling 2026-07-26,
// server/AGENTS.md §8): typed → the manual's outsource assignee, ad-hoc → the
// dispatcher's own spec; the dispatcher pass only fills what the manual left
// blank. Reading it as one global priority order once broke every typed dispatch.
//
// Known limitation: outsourceSpecOf pre-fills Runtime=claude, so a codex creator's
// typed task snapshots the creator's codex Machine but not its Model, and the
// worker stalls with machine_unavailable.
func inheritDispatchSpec(spec dispatchSpec, manualSpec *outsourceTypeSpec, dispatcher *Member) dispatchSpec {
	if manualSpec != nil {
		spec = fillDispatchSpecFrom(spec, dispatchSpec{
			Runtime: manualSpec.Runtime, Model: manualSpec.Model,
			Effort: manualSpec.Effort, Machine: manualSpec.Machine})
	}
	if dispatcher != nil {
		spec = fillDispatchSpecFrom(spec, dispatchSpec{
			Runtime: dispatcher.Runtime, Model: dispatcher.Model,
			Effort: dispatcher.Effort, Machine: dispatcher.DesiredMachineID})
	}
	return defaultedDispatchSpec(spec)
}

func fillDispatchSpecFrom(spec, src dispatchSpec) dispatchSpec {
	// srcRuntime != "" is required: NormalizeRuntime maps blank to claude, which
	// would pair a runtime-less source's codex model with a claude boot.
	srcRuntime := strings.TrimSpace(src.Runtime)
	if spec.Runtime == "" && srcRuntime != "" && ValidRuntime(NormalizeRuntime(srcRuntime)) {
		spec.Runtime = NormalizeRuntime(srcRuntime)
	}
	if spec.Model == "" && srcRuntime != "" && NormalizeRuntime(srcRuntime) == spec.Runtime {
		spec.Model = src.Model
	}
	if spec.Effort == "" && validEffort(src.Effort) {
		spec.Effort = src.Effort
	}
	if spec.Machine == "" {
		spec.Machine = src.Machine
	}
	return spec
}

// defaultedDispatchSpec deliberately has no machine default (owner ruling
// 2026-07-25): an unchosen placement is not a placement, and the spawn seam
// (pickWorkerWarden) fails closed with a visible reason.
func defaultedDispatchSpec(spec dispatchSpec) dispatchSpec {
	if spec.Runtime == "" {
		spec.Runtime = RuntimeClaude
	}
	if spec.Effort == "" {
		spec.Effort = "medium"
	}
	return spec
}

// publishTaskDueSoonLeadChanged tells the cockpit its task counts and due
// lanes are stale: the workspace lead moves every task that follows it at once,
// with no task row written.
func (s *apiServer) publishTaskDueSoonLeadChanged(trigger string) {
	s.hub.Publish("task", "patch", "task", wireOwnerID+"::"+settingTaskDueSoonLeadMinutes,
		nil, audienceOwnerOnly(), trigger)
}

func (s *apiServer) publishOutsourceWorker(w OutsourceWorker, trigger string) {
	s.publishMemberPatch(memberFromWorker(w), trigger)
}

func (s *apiServer) publishTaskManual(typeKey, trigger string) {
	s.hub.Publish("task_manual", "patch", "task_manual",
		wireOwnerID+"::"+typeKey, nil, audienceOwnerOnly(), trigger)
}

func (s *apiServer) resolveTask(taskID string) (*Task, error) {
	t, err := s.dal.GetTask(taskID)
	if err != nil {
		return nil, err
	}
	if t == nil {
		return nil, errNotFound
	}
	return t, nil
}

func (s *apiServer) taskDTOOf(t Task) (taskDTO, error) {
	steps, err := s.dal.ListTaskSteps(t.ID)
	if err != nil {
		return taskDTO{}, err
	}
	deps, err := s.dal.ListTaskDeps(t.ID)
	if err != nil {
		return taskDTO{}, err
	}
	dto := newTaskDTO(t, steps, deps, s.replyCardStatusesForSteps(steps), s.stepNoteCap(), nowSecs())
	artifactCount, err := s.dal.CountTaskArtifacts(t.ID)
	if err != nil {
		return taskDTO{}, err
	}
	dto.ArtifactCount = artifactCount
	blocking, err := s.tasksWaitingOn(t.ID)
	if err != nil {
		return taskDTO{}, err
	}
	dto.Blocking = blocking
	return dto, nil
}

// tasksWaitingOn: the blocker's side is delivered only by this read — no
// message is ever sent to it (owner ruling). Terminal waiters are filtered here,
// not in SQL, so the query stays the one releaseDependentsOnClose uses.
func (s *apiServer) tasksWaitingOn(taskID string) ([]taskDepRefDTO, error) {
	waiters, err := s.dal.ListTasksBlockedBy(taskID)
	if err != nil {
		return nil, err
	}
	out := []taskDepRefDTO{}
	for _, w := range waiters {
		if TaskIsTerminal(w.Status) {
			continue
		}
		out = append(out, taskDepRefDTO{
			ID: w.ID, TaskNo: TaskNo(w.ID), Title: w.Title, Status: w.Status,
		})
	}
	return out, nil
}

func (s *apiServer) taskArtifactDTOs(taskID string) ([]taskArtifactDTO, error) {
	arts, err := s.dal.ListTaskArtifacts(taskID)
	if err != nil {
		return nil, err
	}
	retained, err := s.dal.TaskArtifactHistoryCounts(taskID)
	if err != nil {
		return nil, err
	}
	ids := make([]string, len(arts))
	for i, a := range arts {
		ids[i] = a.AttachmentID
	}
	blobOf, err := s.artifactBlobs(ids)
	if err != nil {
		return nil, err
	}
	out := []taskArtifactDTO{}
	for _, a := range arts {
		att, deleted, err := blobOf(a.AttachmentID)
		if err != nil {
			return nil, err
		}
		dto := newTaskArtifactDTO(a, att, retained[a.ID])
		if dto.Deleted = deleted; deleted != nil {
			dto.URL = ""
		}
		out = append(out, dto)
	}
	return out, nil
}

func (s *apiServer) replyCardStatusesForSteps(steps []TaskStep) map[string]string {
	out := map[string]string{}
	for _, st := range steps {
		if st.ReplyCardID == "" {
			continue
		}
		if _, seen := out[st.ReplyCardID]; seen {
			continue
		}
		if c, err := s.dal.GetReplyCard(st.ReplyCardID); err == nil && c != nil {
			out[st.ReplyCardID] = c.Status
		}
	}
	return out
}

func stepCardSettledOn(q sqlRowQuerier, st TaskStep) (bool, error) {
	if st.ReplyCardID == "" {
		return false, nil
	}
	c, err := getReplyCardOn(q, st.ReplyCardID)
	if err != nil {
		return false, err
	}
	return c != nil && (c.Status == replyCardStatusAnswered ||
		c.Status == replyCardStatusExpired), nil
}

func (s *apiServer) writeTask(w http.ResponseWriter, t Task) {
	dto, err := s.taskDTOOf(t)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, dto)
}

// writeTaskWriteReceipt returns the description as size + sha256 so a caller can
// confirm what landed without the text: the update writes trim, create_task does not.
func (s *apiServer) writeTaskWriteReceipt(w http.ResponseWriter, t Task) {
	steps, err := s.dal.ListTaskSteps(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	deps, err := s.dal.ListTaskDeps(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	if deps == nil {
		deps = []string{}
	}
	arts, err := s.dal.ListTaskArtifacts(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	done, total := TaskProgress(steps)
	var closedTS *float64
	if t.ClosedTS > 0 {
		closedTS = &t.ClosedTS
	}
	writeJSON(w, http.StatusOK, taskWriteReceiptDTO{
		TaskID:               t.ID,
		Title:                t.Title,
		Status:               t.Status,
		ExecutorID:           t.ExecutorID,
		ExecutorKind:         t.ExecutorKind,
		Lock:                 t.Lock,
		ClosedTS:             closedTS,
		DuplicateOf:          t.DuplicateOf,
		Deps:                 deps,
		ProgressDone:         done,
		ProgressTotal:        total,
		ArtifactCount:        len(arts),
		DescriptionSizeChars: utf8.RuneCountInString(t.Description),
		DescriptionSha256:    receiptSha256(t.Description),
	})
}

func (s *apiServer) writeTaskArtifactReceipt(w http.ResponseWriter, t Task, artifactID string) {
	arts, err := s.dal.ListTaskArtifacts(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, taskArtifactReceiptDTO{
		TaskID: t.ID, ArtifactID: artifactID, ArtifactCount: len(arts),
	})
}

func (s *apiServer) writeTaskStepStatusReceipt(w http.ResponseWriter, t Task, step TaskStep, arrived bool) {
	steps, err := s.dal.ListTaskSteps(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	done, total := TaskProgress(steps)
	var closedTS *float64
	if t.ClosedTS > 0 {
		closedTS = &t.ClosedTS
	}
	writeJSON(w, http.StatusOK, taskStepStatusReceiptDTO{
		TaskID: t.ID, StepID: step.ID, StepStatus: step.Status,
		WaitingReason: t.WaitingReason, TaskStatus: t.Status,
		ClosedTS: closedTS, ProgressDone: done, ProgressTotal: total,
		ReadyForDoneNote: readyForDoneNote(arrived),
		NextStepNote:     nextStepNote(step.Status, steps),
	})
}

// taskActorRefusal is matched verbatim by the range tests (the error code is
// derived from the HTTP status, so the sentence is what tells guards apart).
// Reword it only here; never fork the literal at a call site or in a test.
const taskActorRefusal = "caller is not the task's executor"

func underHandover(t Task) bool {
	return t.Lock == TaskLockReassigning && t.ReassignedFrom != ""
}

// memberLookup is how the task authz below reads the roster: s.dal.GetMember
// before a transaction, membersOn(tx) inside one — a read through s.dal inside
// the transaction waits on the connection the transaction holds.
type memberLookup func(id string) (*Member, error)

func membersOn(q sqlRowQuerier) memberLookup {
	return func(id string) (*Member, error) { return getMemberOn(q, id) }
}

// predecessorHoldsTask: released workers and dismissed members are both
// roster_status=removed. Fail-closed on a lookup error, unlike authz.go's
// fail-open revocation gate — this grants rights beyond the executor rule.
func predecessorHoldsTask(member memberLookup, t Task) bool {
	if !underHandover(t) {
		return false
	}
	m, err := member(t.ReassignedFrom)
	return err == nil && m != nil && m.RosterStatus != RosterStatusRemoved
}

func actingExecutorOf(member memberLookup, t Task) string {
	if !underHandover(t) {
		return t.ExecutorID
	}
	if predecessorHoldsTask(member, t) {
		return t.ReassignedFrom
	}
	return ""
}

func callerMayDriveTask(member memberLookup, r *http.Request, t Task) bool {
	if principalAtLeast(resolvePrincipal(claimsFromContext(r.Context()), member), principalAdminAgent) {
		return true
	}
	return currentActor(r) == actingExecutorOf(member, t)
}

func callerMayClaimTask(member memberLookup, r *http.Request, t Task) bool {
	if principalAtLeast(resolvePrincipal(claimsFromContext(r.Context()), member), principalAdminAgent) {
		return true
	}
	return currentActor(r) == t.ExecutorID
}

// callerMayEditTaskText lets the creator act as executor while nobody holds the
// executor's rights (a 發包 ticket the scheduler has not bound yet — possibly
// forever), and only at the text doors: owner ruling rc-1bb6e01c4bf7
// 「只開『改文字類』那幾道（改描述／標題／產物增刪／步驟筆記），不含凍結、撤票、改派」.
// Calling it from any other handler reverses that ruling.
func callerMayEditTaskText(member memberLookup, r *http.Request, t Task) bool {
	if callerMayDriveTask(member, r, t) {
		return true
	}
	if underHandover(t) || t.ExecutorID != "" || t.CreatorID == "" {
		return false
	}
	return currentActor(r) == t.CreatorID
}

type taskCaller struct {
	principal principalClass
	actorID   string
	member    *Member
}

func (c taskCaller) isOutsource() bool    { return isOutsourceMember(c.member) }
func (c taskCaller) isAdminCapable() bool { return principalAtLeast(c.principal, principalAdminAgent) }

func taskCallerOf(member memberLookup, r *http.Request) (taskCaller, error) {
	actorID := currentActor(r)
	if currentScope(r) == "owner" {
		return taskCaller{principal: principalOwner, actorID: actorID}, nil
	}
	m, err := member(actorID)
	if err != nil {
		return taskCaller{principal: principalAgent, actorID: actorID}, err
	}
	return taskCaller{principal: classifyMember(m), actorID: actorID, member: m}, nil
}

func authorizeTaskCreate(c taskCaller, willOutsource bool, manualAssigneeMemberID, executorID string) (int, string) {
	if c.isOutsource() {
		return http.StatusForbidden, "outsource members may not create tasks"
	}
	// Before the willOutsource exit on purpose: a typed task whose manual names
	// member X is X-only even when sent to outsource (no admin exemption).
	if manualAssigneeMemberID != "" {
		if c.actorID != manualAssigneeMemberID {
			return http.StatusForbidden,
				"a typed task assigned to member '" + manualAssigneeMemberID +
					"' may only be created by that member"
		}
		return 0, ""
	}
	if willOutsource {
		return 0, ""
	}
	if !c.isAdminCapable() && c.actorID != executorID {
		return http.StatusForbidden,
			"an ad-hoc task may only name yourself as executor (or be dispatched to an outsource member)"
	}
	return 0, ""
}

// closeTask is the one close every door goes through. may is the door's authz
// refusal and stamp its remaining refusals plus the columns it stamps; both run
// again on the row read inside the transaction that writes the close, so a task
// closed or re-pointed after the early check is judged as it stands. They run
// inside that transaction: reach the database only through the lookup / querier
// they are handed, never s.dal.
func (s *apiServer) closeTask(
	w http.ResponseWriter, r *http.Request, taskID, status string,
	may func(member memberLookup, t Task) error,
	stamp func(q sqlRowQuerier, t *Task) error,
) {
	t, err := s.resolveTask(taskID)
	if err != nil {
		writeResolveError(w, err, "task", taskID)
		return
	}
	if err := closeRefusal(s.dal.GetMember, *t, may); err != nil {
		writeTxError(w, err)
		return
	}
	now := nowSecs()
	trigger := requestTrigger(r)
	var closed Task
	cancelledReminders := false
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := getTaskOn(tx, taskID)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "task '"+taskID+"' not found")
		}
		if err := closeRefusal(membersOn(tx), *cur, may); err != nil {
			return err
		}
		if stamp != nil {
			if err := stamp(tx, cur); err != nil {
				return err
			}
		}
		cur.Status = status
		// claim_task and the handover-timeout reaper read the lock without the
		// status, so a closed task must not keep it.
		cur.Lock = TaskLockNone
		cur.ClosedTS = now
		cur.UpdatedTS = now
		closed = *cur
		if cancelledReminders, err = deleteRemindersOfTaskOn(tx, taskID); err != nil {
			return err
		}
		return putTaskOn(tx, *cur, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.afterTaskClosed(&closed, now, trigger)
	if cancelledReminders {
		s.publishReminders(trigger)
	}
	s.writeTaskWriteReceipt(w, closed)
}

func closeRefusal(member memberLookup, t Task, may func(memberLookup, Task) error) error {
	if may != nil {
		if err := may(member, t); err != nil {
			return err
		}
	}
	if TaskIsTerminal(t.Status) {
		return refuseInTx(http.StatusConflict, taskAlreadyClosedRefusal(t))
	}
	return nil
}

// afterTaskClosed runs once the close has committed: it takes outsourceMu
// (dismissOutsourceWorkersForTask) and announces, neither of which may happen
// inside the transaction.
func (s *apiServer) afterTaskClosed(t *Task, now float64, trigger string) {
	// After the terminal write on purpose: the card-hold release's orphan branch
	// then leaves the closed task untouched (no resume, no UpdatedTS bump). Nothing
	// else removes these cards — the answer route 409s orphans.
	if _, err := s.expireWaitingCardsForTask(t.ID, now, trigger); err != nil {
		taskLog("close %s: reply-card sweep failed (cards left waiting): %v", t.ID, err)
	}
	// Every close dismisses the bound workers — no door opts out, force_done and
	// terminate included (owner ruling rc-571b665bc047: 「外包改在按下結案那一刻遣散」).
	bound := s.dismissOutsourceWorkersForTask(t.ID, now, trigger)
	// Sweeps the bound workers' unbound cards (linked_task=null), which the
	// task sweep above cannot reach. Outside dismissOutsourceWorkersForTask on
	// purpose: card writes must not run under outsourceMu.
	for _, workerID := range bound {
		if _, err := s.expireWaitingCardsByAuthor(workerID, now, trigger); err != nil {
			taskLog("close %s: card sweep for dismissed worker %s failed: %v",
				t.ID, workerID, err)
		}
	}
	// After the dismissals: a dismissed worker's unbound secret cards are due too.
	s.sweepSecretCardsBestEffort(trigger)
	s.publishTask(*t, trigger)
	s.releaseDependentsOnClose(*t, now, trigger)
	// The text comes only from the 〈任務收尾〉 document; "" (unrenderable) sends
	// nothing — do not add a Go fallback (a second source of truth). It is a
	// durable chat row, not an SSE push or a ticket note: the executor is often
	// offline, and the wake snapshot lists only open tasks.
	if sig := decideTaskCloseNudge(*t); sig != nil {
		sig.ClosedBy = trigger
		sig.Reason = s.taskNoticeText(docKindTaskCloseout, map[string]string{
			"task_no":   sig.TaskNo,
			"closed_by": sig.ClosedBy,
		})
		if sig.Reason != "" {
			s.postTaskChat(*t, wireSystemSender, sig.To, sig.Reason, trigger,
				map[string]any{"closed_by": sig.ClosedBy})
		}
	}
}

// readyForDoneReceiptNote is wire (ready_for_done_note) and owner-fixed wording;
// it is deliberately a constant, not text read from a boot doc.
const readyForDoneReceiptNote = "This report completed every step of the task, so the task now stands ready to close (ready_for_done). Finish the close-out by following the system's close-out instructions, then close the task."

func readyForDoneNote(arrived bool) string {
	if arrived {
		return readyForDoneReceiptNote
	}
	return ""
}

// nextStepReceiptNote is wire (next_step_note) and a constant like the note above.
const nextStepReceiptNote = `The next step is "%s". When you start working on it, report it as in_progress first, so that its start time is recorded.`

func nextStepNote(reportedStatus string, planOrder []TaskStep) string {
	if reportedStatus != StepStatusDone {
		return ""
	}
	for _, st := range planOrder {
		if st.Status == StepStatusPending {
			return fmt.Sprintf(nextStepReceiptNote, st.Name)
		}
	}
	return ""
}

// rederiveTask reports whether the task has just arrived at ready_for_done.
func rederiveTask(t *Task, steps []TaskStep, now float64) bool {
	was := t.Status
	RecomputeTaskStatus(t, steps)
	arrived := was != TaskStatusReadyForDone && t.Status == TaskStatusReadyForDone
	if arrived {
		t.ReadyForDoneVisits++
	}
	t.UpdatedTS = now
	return arrived
}

func (s *apiServer) announceDerivedTask(t Task, arrivedReadyForDone bool, trigger string) {
	s.publishTask(t, trigger)
	if arrivedReadyForDone {
		s.postReadyForDoneNotice(t, trigger)
	}
}

// openTaskToDriveOn is the in-transaction re-read every read-decide-write door
// gated on callerMayDriveTask starts from: the row the handler read before the
// transaction may have been closed or handed to someone else since, and writing
// that copy back reopens the task (status and closed_ts ride in the whole-row
// upsert). It answers in the order those doors answer before the transaction:
// 404, 403, then 409.
func openTaskToDriveOn(tx *writeTx, r *http.Request, taskID string) (*Task, error) {
	t, err := getTaskOn(tx, taskID)
	if err != nil {
		return nil, err
	}
	if t == nil {
		return nil, refuseInTx(http.StatusNotFound, "task '"+taskID+"' not found")
	}
	if !callerMayDriveTask(membersOn(tx), r, *t) {
		return nil, refuseInTx(http.StatusForbidden, taskActorRefusal)
	}
	if TaskIsTerminal(t.Status) {
		return nil, refuseInTx(http.StatusConflict, taskAlreadyClosedRefusal(*t))
	}
	return t, nil
}

// persistDerivedTaskOn rewrites the task from its steps as they stand in tx;
// the caller announces the result after commit (announceDerivedTask).
func persistDerivedTaskOn(tx *writeTx, t *Task, now float64) (bool, error) {
	steps, err := listTaskStepsOn(tx, t.ID)
	if err != nil {
		return false, err
	}
	arrived := rederiveTask(t, steps, now)
	return arrived, putTaskOn(tx, *t, taskWriteUpsert)
}

func (s *apiServer) postReadyForDoneNotice(t Task, trigger string) {
	if t.ExecutorID == "" {
		return
	}
	notice := s.taskNoticeText(docKindTaskReadyForDone, map[string]string{
		"task_no":  TaskNo(t.ID),
		"visit_no": strconv.Itoa(t.ReadyForDoneVisits),
	})
	if notice == "" {
		return
	}
	s.postTaskChat(t, wireSystemSender, t.ExecutorID, notice, trigger, nil)
}

// reconcileTaskStatusesOnBoot sends no 〈任務可結案〉 notice and no SSE on purpose:
// it repairs drifted rows, it does not report arrivals — a notice here would post
// one row per drifted task after any derivation change.
func (s *apiServer) reconcileTaskStatusesOnBoot() (int, error) {
	tasks, err := s.dal.ListOpenTasks()
	if err != nil {
		return 0, err
	}
	now := nowSecs()
	fixed := 0
	for i := range tasks {
		t := tasks[i]
		steps, err := s.dal.ListTaskSteps(t.ID)
		if err != nil {
			return fixed, err
		}
		derived := DeriveTaskStatus(steps)
		reason := ""
		for _, st := range steps {
			if st.Status == StepStatusWaitingExternal {
				reason = st.WaitingReason
				break
			}
		}
		if derived == t.Status && reason == t.WaitingReason {
			continue
		}
		t.Status = derived
		t.WaitingReason = reason
		t.UpdatedTS = now
		if err := s.dal.PutTask(t); err != nil {
			return fixed, err
		}
		fixed++
	}
	return fixed, nil
}

func manualAssignee(m TaskManual) (map[string]any, error) {
	out := map[string]any{}
	if m.Assignee == "" {
		return out, nil
	}
	if err := json.Unmarshal([]byte(m.Assignee), &out); err != nil {
		return nil, err
	}
	return out, nil
}

const resumeTasksN = 5

// resumeTasksFor serves light rows (owner ruling T-3f31: 任務不該包含細節 — no
// step text); detail_chars is the rune size of the omitted plan text, which
// agents read to decide whether to get_task.
func (s *apiServer) resumeTasksFor(actor string) ([]resumeTaskDTO, int, error) {
	out := []resumeTaskDTO{}
	if actor == "" {
		return out, 0, nil
	}
	tasks, err := s.dal.ListOpenTasksByExecutor(actor, resumeTasksN)
	if err != nil {
		return nil, 0, err
	}
	total, err := s.dal.CountOpenTasksByExecutor(actor)
	if err != nil {
		return nil, 0, err
	}
	for _, t := range tasks {
		steps, err := s.dal.ListTaskSteps(t.ID)
		if err != nil {
			return nil, 0, err
		}
		currentID, currentName := CurrentStep(steps)
		detailChars := 0
		answered := []resumeAnsweredCardStepDTO{}
		for _, st := range steps {
			// The card-hold release puts an answered step back to in_progress, so only the
			// card status tells "answer arrived, not yet acted on" from active work.
			if st.Status == StepStatusInProgress && st.ReplyCardID != "" {
				c, err := s.dal.GetReplyCard(st.ReplyCardID)
				if err != nil {
					return nil, 0, err
				}
				if c != nil && c.Status == replyCardStatusAnswered {
					answered = append(answered, resumeAnsweredCardStepDTO{
						StepID:   st.ID,
						StepName: st.Name,
						CardID:   st.ReplyCardID,
					})
				}
			}
			detailChars += len([]rune(st.Name)) + len([]rune(st.DoD))
		}
		done, stepTotal := TaskProgress(steps)
		blockingRefs, err := s.tasksWaitingOn(t.ID)
		if err != nil {
			return nil, 0, err
		}
		blocking := []string{}
		for _, b := range blockingRefs {
			blocking = append(blocking, b.ID)
		}
		out = append(out, resumeTaskDTO{
			ID:                 t.ID,
			TaskNo:             TaskNo(t.ID),
			TypeKey:            t.TypeKey,
			Title:              t.Title,
			Status:             t.Status,
			Priority:           t.Priority,
			WaitingReason:      t.WaitingReason,
			CurrentStepID:      currentID,
			CurrentStepName:    currentName,
			ProgressDone:       done,
			ProgressTotal:      stepTotal,
			DetailChars:        detailChars,
			UpdatedTS:          t.UpdatedTS,
			Lock:               t.Lock,
			ReassignedFrom:     t.ReassignedFrom,
			ReassignedFromKind: t.ReassignedFromKind,
			Blocking:           blocking,

			AnsweredCardSteps: answered,
		})
	}
	return out, total, nil
}

func (s *apiServer) HandleListTasksApiTasksGet(w http.ResponseWriter, r *http.Request, params HandleListTasksApiTasksGetParams) {
	status := trimmedOrEmpty(params.Status)
	if status != "" && !ValidTaskStatus(status) {
		writeError(w, http.StatusBadRequest,
			"status must be one of not_started, in_progress, waiting_owner, waiting_external, reassigning, done, terminated, duplicated")
		return
	}
	page, refusal := parseTaskPageQuery(taskPageParams{
		Statuses: params.Statuses, Executors: params.Executors, Types: params.Types,
		Due: params.Due, Ids: params.Ids, Q: params.Q, GroupBy: params.GroupBy,
		Lane: params.Lane, Limit: params.Limit, Offset: params.Offset,
	})
	if refusal != "" {
		writeError(w, http.StatusBadRequest, refusal)
		return
	}
	filter := page.rowFilter()
	filter.IDs = setValues(page.ids)
	filter.Executors = setValues(page.executors)
	filter.Status = status
	filter.TypeKey = trimmedOrEmpty(params.Type)
	filter.Executor = trimmedOrEmpty(params.Executor)
	filter.Open = trimmedOrEmpty(params.Open) == "true"
	tasks, err := s.dal.ListTaskRows(filter)
	if err != nil {
		internalError(w, err)
		return
	}
	clock := taskDueClock{now: nowSecs(), globalLead: s.taskDueSoonLeadMinutesSetting()}
	matched := []TaskListRow{}
	for _, t := range tasks {
		if page.match(t, clock, taskPageAxes{}) {
			matched = append(matched, t)
		}
	}
	if page.groupBy != taskGroupNone {
		roster, err := s.taskLaneRoster(page.groupBy)
		if err != nil {
			internalError(w, err)
			return
		}
		lane, ok := page.laneToList(matched, clock, roster)
		inLane := []TaskListRow{}
		for _, t := range matched {
			if ok && page.laneKeyOf(t, clock) == lane {
				inLane = append(inLane, t)
			}
		}
		matched = inLane
	}
	if page.paged {
		matched = page.window(matched, clock)
	}
	listed := make([]string, 0, len(matched))
	for _, t := range matched {
		listed = append(listed, t.ID)
	}
	progressByTask, err := s.dal.TaskStepProgressOf(listed)
	if err != nil {
		internalError(w, err)
		return
	}
	currentByTask, err := s.dal.TaskCurrentStepOf(listed)
	if err != nil {
		internalError(w, err)
		return
	}
	depsByTask, err := s.dal.TaskDepsOf(listed)
	if err != nil {
		internalError(w, err)
		return
	}
	artifactCountByTask, err := s.dal.TaskArtifactCountsOf(listed)
	if err != nil {
		internalError(w, err)
		return
	}
	blockers, err := s.dal.TaskRowsByID(blockerIDs(depsByTask))
	if err != nil {
		internalError(w, err)
		return
	}
	out := make([]taskListItemDTO, 0, len(matched))
	for _, t := range matched {
		p := progressByTask[t.ID]
		out = append(out, newTaskListItemDTO(
			t, depsByTask[t.ID], p.Done, p.Total, artifactCountByTask[t.ID], blockers,
			currentByTask[t.ID]))
	}
	writeJSON(w, http.StatusOK, out)
}

func blockerIDs(depsByTask map[string][]string) []string {
	set := map[string]bool{}
	for _, deps := range depsByTask {
		for _, id := range deps {
			set[id] = true
		}
	}
	return setValues(set)
}

func setValues(set map[string]bool) []string {
	return slices.Sorted(maps.Keys(set))
}

// taskListMaxIDs mirrors the spec's maxItems on ?ids=.
const taskListMaxIDs = 200

func parseTaskIDSet(raw *[]string) map[string]bool {
	if raw == nil {
		return nil
	}
	set := map[string]bool{}
	for _, v := range *raw {
		if v = strings.TrimSpace(v); v != "" {
			set[v] = true
		}
	}
	return set
}

func parseTaskStatusSet(raw *[]string) (set map[string]bool, badStatus string) {
	if raw == nil {
		return nil, ""
	}
	set = map[string]bool{}
	for _, v := range *raw {
		v = strings.TrimSpace(v)
		if v == "" {
			continue
		}
		if !ValidTaskStatus(v) && v != TaskStatusFilterReassigning {
			return nil, v
		}
		set[v] = true
	}
	return set, ""
}

const (
	taskGroupNone     = "none"
	taskGroupDue      = "due"
	taskGroupPriority = "priority"
	taskGroupExecutor = "executor"
	taskGroupType     = "type"
	taskGroupStatus   = "status"

	taskDueOverdue = "overdue"
	taskDueSoon    = "soon"
	taskDueLater   = "later"
	taskDueNone    = "nodue"

	taskExecutorUnassigned = "unassigned"
	taskTypeAdhoc          = "adhoc"

	taskPageMaxLimit = 200
)

var taskGroupBys = map[string]bool{
	taskGroupNone: true, taskGroupDue: true, taskGroupPriority: true,
	taskGroupExecutor: true, taskGroupType: true, taskGroupStatus: true,
}

// The 任務 page reads these lane orders as its display order; the spec's
// `lanes` description is the contract. ready_for_done is not named there and
// sits where the page's 狀態 dropdown has always listed it.
var (
	taskDueLaneOrder      = []string{taskDueOverdue, taskDueSoon, taskDueLater, taskDueNone}
	taskPriorityLaneOrder = []string{TaskPriorityHigh, TaskPriorityMid, TaskPriorityLow, TaskPriorityFrozen}
	taskStatusLaneOrder   = []string{
		TaskStatusNotStarted, TaskStatusInProgress, TaskStatusWaitingOwner,
		TaskStatusWaitingExternal, TaskStatusReadyForDone, TaskStatusDone,
		TaskStatusTerminated, TaskStatusDuplicated,
	}
)

type taskPageParams struct {
	Statuses, Executors, Types, Due, Ids *[]string
	Q, GroupBy, Lane                     *string
	Limit, Offset                        *int
}

// taskPageQuery is the 任務 page's ask, shared by the list and the count so the
// rows one returns and the numbers the other reports cannot disagree.
type taskPageQuery struct {
	// sent: some page param was on the URL, so the count owes its list_* fields.
	sent bool
	// paged: limit, offset or group_by was given, so rows come in page order.
	paged     bool
	statuses  map[string]bool
	executors map[string]bool
	types     map[string]bool
	due       map[string]bool
	ids       map[string]bool
	q         string
	groupBy   string
	lane      *string
	limit     int
	offset    int
}

// rowFilter is the part of the ask that the list and every number of the count
// share, so the database can apply it for both. The rest stays in match: the
// count leaves ids and executors out of some numbers, the due buckets depend on
// the clock, and SQLite folds case only for ASCII, which ?q= does not.
func (q taskPageQuery) rowFilter() taskListFilter {
	return taskListFilter{
		Statuses: setValues(q.statuses), Types: setValues(q.types), HasDue: len(q.due) > 0,
	}
}

type taskDueClock struct {
	now        float64
	globalLead int
}

// taskPageAxes names the axes a count leaves out of its scope.
type taskPageAxes struct {
	skipExecutors bool
	skipIDs       bool
	skipDue       bool
}

func parseTaskPageQuery(p taskPageParams) (taskPageQuery, string) {
	q := taskPageQuery{groupBy: taskGroupNone}
	q.sent = p.Statuses != nil || p.Executors != nil || p.Types != nil ||
		p.Due != nil || p.Ids != nil || p.Q != nil || p.GroupBy != nil || p.Lane != nil
	q.paged = p.Limit != nil || p.Offset != nil || p.GroupBy != nil

	statuses, badStatus := parseTaskStatusSet(p.Statuses)
	if badStatus != "" {
		return q, "statuses must each be one of not_started, in_progress, waiting_owner, " +
			"waiting_external, reassigning, done, terminated, duplicated — got '" + badStatus + "'"
	}
	q.statuses = statuses
	q.ids = parseTaskIDSet(p.Ids)
	if len(q.ids) > taskListMaxIDs {
		return q, "ids may name at most " + strconv.Itoa(taskListMaxIDs) +
			" tasks — got " + strconv.Itoa(len(q.ids))
	}
	q.executors = parseTaskIDSet(p.Executors)
	q.types = parseTaskIDSet(p.Types)
	q.due = parseTaskIDSet(p.Due)
	for v := range q.due {
		if v != taskDueOverdue && v != taskDueSoon {
			return q, "due must each be one of overdue, soon — got '" + v + "'"
		}
	}
	q.q = strings.ToLower(trimmedOrEmpty(p.Q))
	if g := trimmedOrEmpty(p.GroupBy); g != "" {
		if !taskGroupBys[g] {
			return q, "group_by must be one of none, due, priority, executor, type, status — got '" + g + "'"
		}
		q.groupBy = g
	}
	if p.Lane != nil {
		if q.groupBy == taskGroupNone {
			return q, "lane needs a group_by other than none"
		}
		lane := strings.TrimSpace(*p.Lane)
		q.lane = &lane
	}
	if p.Limit != nil {
		if *p.Limit < 1 || *p.Limit > taskPageMaxLimit {
			return q, "limit must be between 1 and " + strconv.Itoa(taskPageMaxLimit) +
				" — got " + strconv.Itoa(*p.Limit)
		}
		q.limit = *p.Limit
	}
	if p.Offset != nil {
		if *p.Offset < 0 {
			return q, "offset must be 0 or more — got " + strconv.Itoa(*p.Offset)
		}
		q.offset = *p.Offset
	}
	return q, ""
}

func (c taskDueClock) bucketOf(t TaskListRow) string {
	if t.DueTs <= 0 {
		return taskDueNone
	}
	if t.DueTs <= c.now {
		return taskDueOverdue
	}
	if t.DueTs-float64(c.leadOf(t))*secondsPerMinute <= c.now {
		return taskDueSoon
	}
	return taskDueLater
}

func (c taskDueClock) leadOf(t TaskListRow) int {
	if t.DueSoonLeadMinutes > 0 {
		return t.DueSoonLeadMinutes
	}
	return c.globalLead
}

// taskExecutorKeyOf is the 負責人 key: a staff task is its member, an outsource
// task is "outsource" once a worker holds it and "unassigned" before.
func taskExecutorKeyOf(t TaskListRow) string {
	if t.ExecutorKind == TaskExecutorStaff {
		return t.ExecutorID
	}
	if t.ExecutorID == "" {
		return taskExecutorUnassigned
	}
	return TaskExecutorOutsource
}

func taskTypeKeyOf(t TaskListRow) string {
	if t.TypeKey == "" {
		return taskTypeAdhoc
	}
	return t.TypeKey
}

// match decides what rowFilter left open.
func (q taskPageQuery) match(t TaskListRow, clock taskDueClock, skip taskPageAxes) bool {
	if !skip.skipIDs && len(q.ids) > 0 && !q.ids[t.ID] {
		return false
	}
	if !skip.skipExecutors && len(q.executors) > 0 && !q.executors[taskExecutorKeyOf(t)] {
		return false
	}
	if !skip.skipDue && len(q.due) > 0 &&
		(TaskIsTerminal(t.Status) || !q.due[clock.bucketOf(t)]) {
		return false
	}
	if q.q != "" && !strings.Contains(strings.ToLower(t.ID), q.q) &&
		!strings.Contains(strings.ToLower(t.Title), q.q) {
		return false
	}
	return true
}

func (q taskPageQuery) laneKeyOf(t TaskListRow, clock taskDueClock) string {
	switch q.groupBy {
	case taskGroupDue:
		return clock.bucketOf(t)
	case taskGroupPriority:
		return t.Priority
	case taskGroupExecutor:
		return taskExecutorKeyOf(t)
	case taskGroupType:
		return taskTypeKeyOf(t)
	case taskGroupStatus:
		return t.Status
	}
	return ""
}

// taskLaneRoster is the member order the executor lanes follow — the order
// GET /api/members lists them in.
func (s *apiServer) taskLaneRoster(groupBy string) ([]string, error) {
	if groupBy != taskGroupExecutor {
		return nil, nil
	}
	members, err := s.dal.ListMembers()
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(members))
	for _, m := range members {
		if m.RosterStatus != RosterStatusRemoved {
			ids = append(ids, m.ID)
		}
	}
	return ids, nil
}

// lanes counts the tasks per lane and orders the non-empty ones for display.
func (q taskPageQuery) lanes(tasks []TaskListRow, clock taskDueClock, roster []string) []taskCountLaneDTO {
	counts := map[string]int{}
	for _, t := range tasks {
		counts[q.laneKeyOf(t, clock)]++
	}
	var head []string
	switch q.groupBy {
	case taskGroupDue:
		head = taskDueLaneOrder
	case taskGroupPriority:
		head = taskPriorityLaneOrder
	case taskGroupExecutor:
		head = append([]string{TaskExecutorOutsource, taskExecutorUnassigned}, roster...)
	case taskGroupStatus:
		head = taskStatusLaneOrder
	}
	out := []taskCountLaneDTO{}
	for _, key := range head {
		if n := counts[key]; n > 0 {
			out = append(out, taskCountLaneDTO{Key: key, Count: n})
			delete(counts, key)
		}
	}
	adhoc, hasAdhoc := 0, false
	if q.groupBy == taskGroupType {
		adhoc, hasAdhoc = counts[taskTypeAdhoc]
		delete(counts, taskTypeAdhoc)
	}
	rest := make([]string, 0, len(counts))
	for key := range counts {
		rest = append(rest, key)
	}
	sort.Strings(rest)
	for _, key := range rest {
		out = append(out, taskCountLaneDTO{Key: key, Count: counts[key]})
	}
	if hasAdhoc {
		out = append(out, taskCountLaneDTO{Key: taskTypeAdhoc, Count: adhoc})
	}
	return out
}

// laneToList is the lane the rows answer: the one asked for, else the first
// non-empty lane. ok is false when no lane was asked for and none has a task.
func (q taskPageQuery) laneToList(tasks []TaskListRow, clock taskDueClock, roster []string) (string, bool) {
	if q.lane != nil {
		return *q.lane, true
	}
	lanes := q.lanes(tasks, clock, roster)
	if len(lanes) == 0 {
		return "", false
	}
	return lanes[0].Key, true
}

// taskPagePriorityRank differs from the outsource queue's rank on purpose: the
// page lists frozen last and an unknown priority with low.
var taskPagePriorityRank = map[string]int{
	TaskPriorityHigh: 0, TaskPriorityMid: 1, TaskPriorityLow: 2, TaskPriorityFrozen: 3,
}

func taskPageRankOf(p string) int {
	if r, ok := taskPagePriorityRank[p]; ok {
		return r
	}
	return taskPagePriorityRank[TaskPriorityLow]
}

// pageLess is the page order. In the dated lanes of group_by=due the due date
// leads, so the lane reads soonest-first.
func (q taskPageQuery) pageLess(a, b TaskListRow, clock taskDueClock) bool {
	if q.groupBy == taskGroupDue {
		if lane := clock.bucketOf(a); lane != taskDueNone && lane == clock.bucketOf(b) && a.DueTs != b.DueTs {
			return a.DueTs < b.DueTs
		}
	}
	aClosed, bClosed := TaskIsTerminal(a.Status), TaskIsTerminal(b.Status)
	if aClosed != bClosed {
		return !aClosed
	}
	if !aClosed {
		if ra, rb := taskPageRankOf(a.Priority), taskPageRankOf(b.Priority); ra != rb {
			return ra < rb
		}
		if a.CreatedTS != b.CreatedTS {
			return a.CreatedTS > b.CreatedTS
		}
	} else if a.ClosedTS != b.ClosedTS {
		return a.ClosedTS > b.ClosedTS
	}
	return a.ID < b.ID
}

func (q taskPageQuery) window(tasks []TaskListRow, clock taskDueClock) []TaskListRow {
	sort.SliceStable(tasks, func(i, j int) bool { return q.pageLess(tasks[i], tasks[j], clock) })
	if q.offset >= len(tasks) {
		return []TaskListRow{}
	}
	tasks = tasks[q.offset:]
	if q.limit > 0 && q.limit < len(tasks) {
		tasks = tasks[:q.limit]
	}
	return tasks
}

func (q taskPageQuery) count(badge taskCountDTO, tasks []TaskListRow, clock taskDueClock, roster []string) taskPageCountDTO {
	dto := taskPageCountDTO{
		taskCountDTO:   badge,
		ExecutorCounts: map[string]int{},
		Lanes:          []taskCountLaneDTO{},
		Now:            clock.now,
	}
	matched := []TaskListRow{}
	watchDue := len(q.due) > 0 || q.groupBy == taskGroupDue
	for _, t := range tasks {
		if q.match(t, clock, taskPageAxes{skipExecutors: true, skipIDs: true}) {
			if key := taskExecutorKeyOf(t); key != "" {
				dto.ExecutorCounts[key]++
			}
		}
		if watchDue && t.DueTs > 0 && (q.groupBy == taskGroupDue || !TaskIsTerminal(t.Status)) &&
			q.match(t, clock, taskPageAxes{skipExecutors: true, skipIDs: true, skipDue: true}) {
			for _, edge := range []float64{t.DueTs - float64(clock.leadOf(t))*secondsPerMinute, t.DueTs} {
				if edge > clock.now && (dto.ListDueNextChangeTS == nil || edge < *dto.ListDueNextChangeTS) {
					e := edge
					dto.ListDueNextChangeTS = &e
				}
			}
		}
		if q.match(t, clock, taskPageAxes{}) {
			matched = append(matched, t)
		}
	}
	if q.groupBy == taskGroupNone {
		dto.ListTotal = len(matched)
		return dto
	}
	dto.Lanes = q.lanes(matched, clock, roster)
	if lane, ok := q.laneToList(matched, clock, roster); ok {
		for _, l := range dto.Lanes {
			if l.Key == lane {
				dto.ListTotal = l.Count
			}
		}
	}
	return dto
}

func (s *apiServer) HandleTaskCountApiTasksCountGet(w http.ResponseWriter, r *http.Request, params HandleTaskCountApiTasksCountGetParams) {
	page, refusal := parseTaskPageQuery(taskPageParams{
		Statuses: params.Statuses, Executors: params.Executors, Types: params.Types,
		Due: params.Due, Ids: params.Ids, Q: params.Q, GroupBy: params.GroupBy,
		Lane: params.Lane,
	})
	if refusal != "" {
		writeError(w, http.StatusBadRequest, refusal)
		return
	}
	total, open, err := s.dal.TaskCountFacts()
	if err != nil {
		internalError(w, err)
		return
	}
	clock := taskDueClock{now: nowSecs(), globalLead: s.taskDueSoonLeadMinutesSetting()}
	badge := newTaskCountDTO(total, open, clock.globalLead, clock.now)
	if !page.sent {
		writeJSON(w, http.StatusOK, badge)
		return
	}
	tasks, err := s.dal.ListTaskRows(page.rowFilter())
	if err != nil {
		internalError(w, err)
		return
	}
	roster, err := s.taskLaneRoster(page.groupBy)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, page.count(badge, tasks, clock, roster))
}

const secondsPerMinute = 60

func newTaskCountDTO(total int, open []taskDueFact, globalLeadMinutes int, now float64) taskCountDTO {
	dto := taskCountDTO{Total: total, Open: len(open)}
	for _, t := range open {
		if t.DueTs <= 0 {
			continue
		}
		lead := t.DueSoonLeadMinutes
		if lead <= 0 {
			lead = globalLeadMinutes
		}
		soonFrom := t.DueTs - float64(lead)*secondsPerMinute
		if t.DueTs <= now {
			dto.Overdue++
		} else if soonFrom <= now {
			dto.DueSoon++
		}
		for _, edge := range []float64{soonFrom, t.DueTs} {
			if edge > now && (dto.DueNextChangeTS == nil || edge < *dto.DueNextChangeTS) {
				e := edge
				dto.DueNextChangeTS = &e
			}
		}
	}
	return dto
}

func (s *apiServer) HandleGetTaskApiTasksTaskIdGet(w http.ResponseWriter, r *http.Request, taskId string) {
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	s.writeTask(w, *t)
}

// callerMayTerminateTask excludes an outsource worker on purpose: the owner's
// 「執行者」 ruling (rc-b896e3f641e7) did not cover contractors; widening needs a
// new ruling.
func callerMayTerminateTask(member memberLookup, r *http.Request, t Task) (bool, string) {
	c, err := taskCallerOf(member, r)
	if err != nil {
		return false, taskActorRefusal
	}
	if c.isAdminCapable() {
		return true, ""
	}
	// DAL.GetMember answers (nil, nil) for a missing row and isOutsource() is false
	// on nil, so without this a worker whose row was deleted could terminate its
	// own task (measured by review: 200).
	if c.member == nil {
		return false, taskActorRefusal
	}
	if c.actorID != actingExecutorOf(member, t) {
		return false, taskActorRefusal
	}
	if c.isOutsource() {
		return false, "an outsource member may not terminate its own task; ask the owner or an admin"
	}
	return true, ""
}

func taskAlreadyClosedRefusal(t Task) string {
	return "task '" + t.ID + "' is already closed (" + t.Status + ")"
}

func (s *apiServer) HandleMarkTaskDoneApiTasksTaskIdMarkDonePost(w http.ResponseWriter, r *http.Request, taskId string) {
	s.closeTask(w, r, taskId, TaskStatusDone,
		func(member memberLookup, t Task) error {
			if !callerMayMarkTaskDone(member, r, t) {
				return refuseInTx(http.StatusForbidden, taskActorRefusal)
			}
			return nil
		},
		func(_ sqlRowQuerier, t *Task) error {
			if t.Status != TaskStatusReadyForDone {
				return refuseInTx(http.StatusConflict,
					"task '"+t.ID+"' is in '"+t.Status+"', not '"+TaskStatusReadyForDone+
						"' — every step has to be reported done before the task can be "+
						"closed as done (or ask the owner or an admin for "+
						"force_task_done)")
			}
			return nil
		})
}

func callerMayMarkTaskDone(member memberLookup, r *http.Request, t Task) bool {
	acting := actingExecutorOf(member, t)
	return acting != "" && currentActor(r) == acting
}

func (s *apiServer) HandleMarkTaskTerminatedApiTasksTaskIdMarkTerminatedPost(w http.ResponseWriter, r *http.Request, taskId string) {
	s.closeTask(w, r, taskId, TaskStatusTerminated,
		func(member memberLookup, t Task) error {
			if ok, reason := callerMayTerminateTask(member, r, t); !ok {
				return refuseInTx(http.StatusForbidden, reason)
			}
			return nil
		}, nil)
}

// Authz is the route floor only (routes.go: Gated(principalAdminAgent, …)) — no
// check in this body on purpose, so the task's own executor gets 403 there.
// reason is optional (owner ruling rc-a92a6252c3bd 「可以不給理由」); do not
// restore a blank-reason 422.
func (s *apiServer) HandleForceTaskDoneApiTasksTaskIdForceDonePost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskForceDoneDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	reason := trimString(strOrEmpty(body.Reason))
	s.closeTask(w, r, taskId, TaskStatusDone, nil,
		func(_ sqlRowQuerier, t *Task) error {
			t.ForcedDoneBy = requestTrigger(r)
			t.ForcedDoneReason = reason
			return nil
		})
}

func (s *apiServer) HandleSetTaskPriorityApiTasksTaskIdPriorityPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskPriorityUpdateDTO
	if !decodeJSONBodyRequired(w, r, &body, "priority") {
		return
	}
	priority := trimString(body.Priority)
	if !ValidTaskPriority(priority) {
		writeError(w, http.StatusBadRequest,
			"priority must be one of high, mid, low, frozen")
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	now := nowSecs()
	var saved Task
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := openTaskToDriveOn(tx, r, t.ID)
		if err != nil {
			return err
		}
		if priority == TaskPriorityFrozen {
			cur.FrozenBy = requestTrigger(r)
		} else {
			cur.FrozenBy = ""
		}
		cur.Priority = priority
		cur.UpdatedTS = now
		saved = *cur
		return putTaskOn(tx, *cur, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishTask(saved, requestTrigger(r))
	writeJSON(w, http.StatusOK, taskPriorityReceiptDTO{
		TaskID: saved.ID, Priority: saved.Priority, FrozenBy: saved.FrozenBy,
	})
}

const taskDueTSPositiveMsg = "due_ts must be greater than 0 (or null to clear)"

// dueTSFromWire maps the wire's null to the stored 0; ok=false for a number <= 0,
// which would otherwise be stored as "no due date".
func dueTSFromWire(due *float64) (float64, bool) {
	if due == nil {
		return 0, true
	}
	if !(*due > 0) {
		return 0, false
	}
	return *due, true
}

var taskDueSoonLeadMinutesRangeMsg = "due_soon_lead_minutes " + dueSoonLeadMinutesRangeMsg + ", or null to follow the Due-soon lead time setting (Settings › General)"

const taskDueSoonLeadNeedsDueMsg = "due_soon_lead_minutes needs a due_ts: a task without a due date has no lead"

// dueSoonLeadMinutesFromWire maps the wire's null to the stored 0 ("follow the
// workspace setting"); ok=false outside the lead range.
func dueSoonLeadMinutesFromWire(lead *int) (int, bool) {
	if lead == nil {
		return 0, true
	}
	if !dueSoonLeadMinutesInRange(*lead) {
		return 0, false
	}
	return *lead, true
}

func (s *apiServer) HandleSetTaskDueApiTasksTaskIdDuePost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskDueUpdateDTO
	sent, ok := decodeJSONBodyPresent(w, r, &body, "due_ts")
	if !ok {
		return
	}
	due, ok := dueTSFromWire(body.DueTs)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, taskDueTSPositiveMsg)
		return
	}
	lead, ok := dueSoonLeadMinutesFromWire(body.DueSoonLeadMinutes)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, taskDueSoonLeadMinutesRangeMsg)
		return
	}
	if due == 0 && lead != 0 {
		writeError(w, http.StatusUnprocessableEntity, taskDueSoonLeadNeedsDueMsg)
		return
	}
	leadSent := sent["due_soon_lead_minutes"]
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	now := nowSecs()
	var saved Task
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := openTaskToDriveOn(tx, r, t.ID)
		if err != nil {
			return err
		}
		cur.DueTs = due
		if leadSent || due == 0 {
			cur.DueSoonLeadMinutes = lead
		}
		cur.UpdatedTS = now
		saved = *cur
		return putTaskOn(tx, *cur, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishTask(saved, requestTrigger(r))
	writeJSON(w, http.StatusOK, taskDueReceiptDTO{
		TaskID:             saved.ID,
		DueTS:              dueTSWire(saved.DueTs),
		DueSoonLeadMinutes: dueSoonLeadMinutesWire(saved.DueSoonLeadMinutes),
	})
}

func (s *apiServer) HandlePostTaskMessageApiTasksTaskIdMessagePost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskMessageDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	addressed := func() (*Task, error) {
		t, err := s.resolveTask(taskId)
		if err == nil && t.ExecutorID == "" {
			err = refuseInTx(http.StatusConflict,
				"task '"+taskId+"' has no executor yet (awaiting assignment)")
		}
		return t, err
	}
	t, err := addressed()
	if err != nil {
		writeResolveTxError(w, err, "task", taskId)
		return
	}
	var inputs []ChatAttachmentInputDTO
	if body.Attachments != nil {
		inputs = *body.Attachments
	}
	if len(inputs) > chatAttachmentsMaxCount {
		writeError(w, http.StatusBadRequest,
			"a message may carry at most 10 attachments")
		return
	}
	resolved, status, problem := s.resolveChatAttachmentInputs(inputs)
	if problem != "" {
		writeError(w, status, problem)
		return
	}
	if _, err := s.resolveChatRecipient(t.ExecutorID); err != nil {
		writeResolveError(w, err, "chat recipient", t.ExecutorID)
		return
	}
	text := trimmedOrEmpty(body.Body)
	var refs []any
	var fresh []ChatAttachment
	if len(resolved) > 0 {
		refs, fresh = pendingAttachments(resolved)
	} else if text == "" {
		writeError(w, http.StatusBadRequest,
			"message must carry text or an attachment")
		return
	}
	var msg ChatMessage
	err = s.dal.inTx(func(tx *writeTx) error {
		t, err := addressed()
		if err != nil {
			return err
		}
		if _, err := resolveChatRecipientOn(tx, t.ExecutorID); err != nil {
			return notFoundRefusal(err, "chat recipient", t.ExecutorID)
		}
		if err := s.referencedAttachmentsGone(resolved); err != nil {
			return err
		}
		meta := map[string]any{
			"task_id":    t.ID,
			"task_title": t.Title,
			"task_type":  t.TypeKey,
		}
		if refs != nil {
			meta["attachments"] = refs
		}
		// Literal, not an i18n key (owner ruling rc-01a07b1b2a12): the label must
		// read the same in every locale so it can be matched; meta.task_id is the
		// machine linkage.
		msgBody := text
		if msgBody != "" {
			msgBody = "[TaskID=" + TaskNo(t.ID) + "] " + msgBody
		}
		msg = ChatMessage{
			ID:        "c-" + newHexID(12),
			Sender:    currentActor(r),
			Recipient: t.ExecutorID,
			Body:      msgBody,
			TS:        nowSecs(),
			Meta:      meta,
		}
		return s.dal.PutChatWithAttachments(msg, fresh)
	})
	if err != nil {
		writeResolveTxError(w, err, "task", taskId)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), requestTrigger(r))
	writeJSON(w, http.StatusOK, chatPostReceiptOf(msg))
}

// Handover flow across files: waiting cards expire (expireWaitingCards,
// api_replycards.go), open steps reset to pending, and the task enters the
// reassigning lock with the predecessor stamped; the predecessor keeps write
// rights (actingExecutorOf) until the successor's claim_task. An outsource
// target lands unassigned and outsource_sched.go mints the successor, which
// finds the task via its boot sequence (reassigning lock + reassigned_from), not
// a chat notice. A bound outsource predecessor stays live to write the handover
// and is dismissed by claim_task or the handover-timeout reaper — by worker id,
// never task_id, since the successor may share the task_id.
func (s *apiServer) HandleReassignTaskApiTasksTaskIdReassignPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskReassignDTO
	if !decodeJSONBodyRequired(w, r, &body, "target") {
		return
	}
	note := trimmedOrEmpty(body.Note)
	if n := utf8.RuneCountInString(note); n > chatBodyMaxChars {
		writeError(w, http.StatusBadRequest, "handover note is "+strconv.Itoa(n)+
			" chars, over the "+strconv.Itoa(chatBodyMaxChars)+"-char limit")
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	caller, err := taskCallerOf(s.dal.GetMember, r)
	if err != nil {
		internalError(w, err)
		return
	}
	if caller.isOutsource() {
		writeError(w, http.StatusForbidden, "outsource members may not reassign tasks")
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	// No frozen check on purpose (owner ruling 2026-08-11: 「我覺得應該移除凍結不能轉派的
	// 限制」). Outsource: outsource_sched.go refuses to mint for a frozen task. Staff:
	// nothing gates it; 全域脈絡 §3.3 tells agents what frozen means — the takeover
	// notice does not (owner removed that caveat 2026-08-22; do not re-add it).
	// Count gates with `grep -rn TaskPriorityFrozen --include=*.go server/ocserverd |
	// grep -v _test`: a prose count was once measured wrong.
	kind := trimString(body.Target.Kind)
	var newMember *Member
	var dispatch dispatchSpec
	switch kind {
	case TaskExecutorStaff:
		if !caller.isAdminCapable() {
			writeError(w, http.StatusForbidden,
				"only the owner or an admin may reassign a task to another member; hand it to an outsource member instead")
			return
		}
		memberID := trimmedOrEmpty(body.Target.MemberId)
		if memberID == "" {
			writeError(w, http.StatusBadRequest,
				"target.member_id is required for kind '"+TaskExecutorStaff+"'")
			return
		}
		m, err := s.dal.GetMember(memberID)
		if err != nil {
			internalError(w, err)
			return
		}
		if m == nil || m.RosterStatus != RosterStatusActive || m.Kind == KindOutsource {
			writeError(w, http.StatusBadRequest,
				"target member '"+memberID+"' is not an active roster member")
			return
		}
		if m.Kind == KindWarden {
			writeError(w, http.StatusBadRequest,
				"target member '"+memberID+"' is a machine (warden) — machines never execute tasks")
			return
		}
		newMember = m
	case TaskExecutorOutsource:
		if body.Target.Runtime != nil {
			dispatch.Runtime = string(*body.Target.Runtime)
			if !ValidRuntime(dispatch.Runtime) {
				writeError(w, http.StatusBadRequest,
					"target.runtime must be 'claude' or 'codex'")
				return
			}
		}
		dispatch.Model = trimmedOrEmpty(body.Target.Model)
		dispatch.Effort = trimmedOrEmpty(body.Target.Effort)
		if dispatch.Effort != "" && !validEffort(dispatch.Effort) {
			writeError(w, http.StatusBadRequest,
				"target.effort must be one of low, medium, high, xhigh, max")
			return
		}
		dispatch.Machine = trimmedOrEmpty(body.Target.Machine)
		if dispatch.Machine != "" {
			if _, err := s.resolveMachine(dispatch.Machine); err != nil {
				writeResolveError(w, err, "machine", dispatch.Machine)
				return
			}
		}
		var manualSpec *outsourceTypeSpec
		if t.TypeKey != "" {
			if manual, err := s.foldTaskManual(t.TypeKey); err == nil && manual != nil {
				manualSpec = outsourceSpecOf(*manual)
			}
		}
		dispatch = inheritDispatchSpec(dispatch, manualSpec, caller.member)
	default:
		// From CanonicalTaskExecutorKind so a pre-rename 'member' is told it was kind-vocab-guard:legacy
		// renamed (owner ruling rc-7574cc804dd6); do not hand-write the set here.
		_, kindErr := CanonicalTaskExecutorKind(kind)
		writeError(w, http.StatusBadRequest, "target.kind: "+kindErr.Error())
		return
	}

	now := nowSecs()
	trigger := requestTrigger(r)

	if kind == TaskExecutorOutsource {
		principal := s.principalOfRequest(r)
		var initiator *Member
		if principal != principalOwner {
			initiator, _ = s.dal.GetMember(currentActor(r))
		}
		gate, err := s.outsourceSpawnGate(outsourceGateRequest{
			PrincipalClass: principal, Initiator: initiator, TaskID: t.ID,
			Runtime: dispatch.Runtime, Model: dispatch.Model,
			Effort: dispatch.Effort, Machine: dispatch.Machine,
			IssuedBy: currentActor(r),
		})
		if err != nil {
			internalError(w, err)
			return
		}
		if gate.Decision == gateDeny {
			writeError(w, http.StatusForbidden,
				"not permitted to hand a task to an outsource member: "+gate.Reason)
			return
		}
	}

	// From here on the task is judged as it stands inside the transaction that
	// writes it: the row read above may since have been closed, handed back or
	// re-pointed, and writing that copy back would undo it.
	var saved Task
	returned := false
	var displaced, displacedKind string
	var oldKind, oldExecutor, leaving, leavingKind, handingOver string
	var expired []expiredReplyCard
	err = s.dal.inTx(func(tx *writeTx) error {
		t, err := openTaskToDriveOn(tx, r, taskId)
		if err != nil {
			return err
		}
		member := membersOn(tx)
		if newMember != nil {
			memberID := newMember.ID
			m, err := member(memberID)
			if err != nil {
				return err
			}
			if m == nil || m.RosterStatus != RosterStatusActive || m.Kind == KindOutsource {
				return refuseInTx(http.StatusBadRequest,
					"target member '"+memberID+"' is not an active roster member")
			}
			if m.Kind == KindWarden {
				return refuseInTx(http.StatusBadRequest,
					"target member '"+memberID+"' is a machine (warden) — machines never execute tasks")
			}
			newMember = m
		}
		if newMember != nil && t.ExecutorKind == TaskExecutorStaff && t.ExecutorID == newMember.ID {
			return refuseInTx(http.StatusConflict,
				"member '"+newMember.ID+"' is already the task's executor")
		}

		if newMember != nil && newMember.ID == t.ReassignedFrom && predecessorHoldsTask(member, *t) {
			returned = true
			displaced, displacedKind = t.ExecutorID, t.ExecutorKind
			t.ExecutorKind = TaskExecutorStaff
			t.ExecutorID = newMember.ID
			t.OutsourceRuntime = RuntimeClaude
			t.OutsourceModel, t.OutsourceEffort, t.OutsourceMachine = "", "", ""
			t.OutsourceDispatched = false
			t.Lock = TaskLockNone
			steps, err := listTaskStepsOn(tx, t.ID)
			if err != nil {
				return err
			}
			t.Status = DeriveTaskStatus(steps)
			if note != "" {
				t.HandoverNote = note
				t.HandoverNoteTS = now
				t.HandoverNoteBy = currentActor(r)
			}
			t.UpdatedTS = now
			saved = *t
			return putTaskOn(tx, *t, taskWriteUpsert)
		}

		oldKind, oldExecutor = t.ExecutorKind, t.ExecutorID
		leaving, leavingKind = oldExecutor, oldKind
		handingOver = oldExecutor
		if underHandover(*t) {
			oldKind, oldExecutor = t.ReassignedFromKind, t.ReassignedFrom
			handingOver = ""
			if predecessorHoldsTask(member, *t) {
				handingOver = oldExecutor
			}
		}

		if expired, err = expireWaitingCardsOfTaskOn(tx, t.ID, now); err != nil {
			return err
		}

		steps, err := listTaskStepsOn(tx, t.ID)
		if err != nil {
			return err
		}
		for _, st := range steps {
			if StepIsTerminal(st.Status) || st.Status == StepStatusPending {
				continue
			}
			st.Status = StepStatusPending
			// started_ts>0 is read system-wide as "work has begun" (migration
			// 00028's Down relies on it), so a reset step must zero it.
			st.StartedTS = 0
			st.FinishedTS = 0
			st.WaitingReason = ""
			if err := putTaskStepOn(tx, st); err != nil {
				return err
			}
		}

		// Re-read the row: the card pass (the card-hold release) may have rewritten it.
		if t, err = getTaskOn(tx, taskId); err != nil {
			return err
		}

		if kind == TaskExecutorStaff {
			t.ExecutorKind = TaskExecutorStaff
			t.ExecutorID = newMember.ID
			t.OutsourceRuntime = RuntimeClaude
			t.OutsourceModel, t.OutsourceEffort, t.OutsourceMachine = "", "", ""
			t.OutsourceDispatched = false
		} else {
			t.ExecutorKind = TaskExecutorOutsource
			t.ExecutorID = ""
			t.OutsourceRuntime = dispatch.Runtime
			t.OutsourceModel = dispatch.Model
			t.OutsourceEffort = dispatch.Effort
			t.OutsourceMachine = dispatch.Machine
			t.OutsourceDispatched = true
		}
		t.Lock = TaskLockReassigning
		stepsAfterReset, err := listTaskStepsOn(tx, t.ID)
		if err != nil {
			return err
		}
		t.Status = DeriveTaskStatus(stepsAfterReset)
		t.WaitingReason = ""
		if note != "" {
			t.HandoverNote = note
			t.HandoverNoteTS = now
			t.HandoverNoteBy = currentActor(r)
		}
		if oldExecutor != "" {
			t.ReassignedFrom = oldExecutor
			t.ReassignedFromKind = oldKind
		}
		t.UpdatedTS = now
		saved = *t
		return putTaskOn(tx, *t, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.announceExpiredReplyCards(expired, trigger)

	if returned {
		if displacedKind == TaskExecutorOutsource && displaced != "" {
			s.dismissOutsourceWorkerByID(displaced, now, trigger)
		}
		s.publishTaskAndReminders(saved, trigger)
		if displaced != "" {
			s.hub.Publish("task", "patch", "task", wireOwnerID+"::"+saved.ID,
				map[string]any{"id": saved.ID, "status": saved.Status, "priority": saved.Priority},
				audienceMembers(displaced), trigger)
		}
		s.writeTaskWriteReceipt(w, saved)
		return
	}

	// Nothing else reaps a displaced unclaimed successor: the handover reaper only
	// dismisses the stamped predecessor.
	if leaving != oldExecutor && leavingKind == TaskExecutorOutsource && leaving != "" {
		s.dismissOutsourceWorkerByID(leaving, now, trigger)
	}

	newExecutorID := ""
	if newMember != nil {
		newExecutorID = newMember.ID
	}
	no := TaskNo(saved.ID)
	if handingOver != "" {
		if notice := s.taskNoticeText(docKindTaskReassignPredecessor, map[string]string{
			"task_no": no,
		}); notice != "" {
			s.postTaskChat(saved, wireSystemSender, handingOver, notice, trigger, nil)
		}
	}
	// The handover note is not pasted into either notice (owner ruling
	// rc-0c36d8739b8f 「拿掉 —— 交接備註只留在任務上」); the successor reads it via get_task.
	if newExecutorID != "" {
		predecessor := ""
		if handingOver != "" {
			// The notice tells its reader to post_chat this party, so it needs the id as
			// well as the name (owner decision 「名字跟 id 不能都給嗎」). The name is
			// quoted: any member can rename itself, and this is the server speaking.
			predecessor = resumeNamed(s.executorLabel(oldKind, handingOver), handingOver)
		}
		if notice := s.takeoverNoticeText(no, predecessor); notice != "" {
			s.postTaskChat(saved, wireSystemSender, newExecutorID, notice, trigger, nil)
		}
	}

	s.publishTaskAndReminders(saved, trigger)
	if leaving != "" && leaving != saved.ExecutorID {
		s.hub.Publish("task", "patch", "task", wireOwnerID+"::"+saved.ID,
			map[string]any{"id": saved.ID, "status": saved.Status, "priority": saved.Priority},
			audienceMembers(leaving), trigger)
	}

	if kind == TaskExecutorOutsource {
		s.outsourceTickNow()
	}
	s.writeTaskWriteReceipt(w, saved)
}

func (s *apiServer) HandleClaimTaskApiTasksTaskIdClaimPost(w http.ResponseWriter, r *http.Request, taskId string) {
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if err := claimRefusal(s.dal.GetMember, r, *t); err != nil {
		writeTxError(w, err)
		return
	}
	now := nowSecs()
	trigger := requestTrigger(r)
	var claimed Task
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := getTaskOn(tx, taskId)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "task '"+taskId+"' not found")
		}
		if err := claimRefusal(membersOn(tx), r, *cur); err != nil {
			return err
		}
		cur.Lock = TaskLockNone
		cur.UpdatedTS = now
		claimed = *cur
		return putTaskOn(tx, *cur, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishTaskAndReminders(claimed, trigger)
	if claimed.ReassignedFromKind == TaskExecutorOutsource && claimed.ReassignedFrom != "" {
		s.dismissOutsourceWorkerByID(claimed.ReassignedFrom, now, trigger)
	}
	s.writeTaskWriteReceipt(w, claimed)
}

func claimRefusal(member memberLookup, r *http.Request, t Task) error {
	if !callerMayClaimTask(member, r, t) {
		return refuseInTx(http.StatusForbidden, taskActorRefusal)
	}
	if t.Lock != TaskLockReassigning {
		return refuseInTx(http.StatusConflict,
			"task '"+t.ID+"' is not awaiting takeover (no reassigning lock)")
	}
	return nil
}

func (s *apiServer) executorLabel(kind, id string) string {
	if id == "" {
		return ""
	}
	switch kind {
	case TaskExecutorStaff:
		if m, err := s.dal.GetMember(id); err == nil && m != nil && m.Name != "" {
			return m.Name
		}
	case TaskExecutorOutsource:
		if w, err := s.dal.GetOutsourceWorker(id); err == nil && w != nil && w.Codename != "" {
			return "Outsource " + w.Codename
		}
	}
	return id
}

func (s *apiServer) postTaskChat(t Task, sender, recipient, body, trigger string, extra map[string]any) {
	meta := map[string]any{
		"task_id":    t.ID,
		"task_title": t.Title,
		"task_type":  t.TypeKey,
	}
	for k, v := range extra {
		meta[k] = v
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    sender,
		Recipient: recipient,
		Body:      body,
		TS:        nowSecs(),
		Meta:      meta,
	}
	if err := s.dal.PutChat(msg); err != nil {
		outsourceLog("task-chat %s: durable message to %s failed (the recipient "+
			"will NOT be told): %v", t.ID, recipient, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), trigger)
}

func (s *apiServer) HandleCreateTaskApiTasksPost(w http.ResponseWriter, r *http.Request) {
	var body TaskCreateDTO
	if !decodeJSONBodyRequired(w, r, &body, "title") {
		return
	}
	title := trimString(body.Title)
	if title == "" {
		writeError(w, http.StatusBadRequest, "title must not be blank")
		return
	}
	priority := trimmedOrEmpty(body.Priority)
	if priority == "" {
		priority = TaskPriorityMid
	}
	if !ValidTaskPriority(priority) {
		writeError(w, http.StatusBadRequest,
			"priority must be one of high, mid, low, frozen")
		return
	}
	due, ok := dueTSFromWire(body.DueTs)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, taskDueTSPositiveMsg)
		return
	}
	dueLead, ok := dueSoonLeadMinutesFromWire(body.DueSoonLeadMinutes)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, taskDueSoonLeadMinutesRangeMsg)
		return
	}
	if due == 0 && dueLead != 0 {
		writeError(w, http.StatusUnprocessableEntity, taskDueSoonLeadNeedsDueMsg)
		return
	}
	inputs := map[string]any{}
	if body.Inputs != nil {
		inputs = *body.Inputs
	}

	// Validation stays a separate statement from the dispatch decision below, which
	// must keep reading body.Target.Kind: the authz-surface scan inventories
	// predicates on a `Kind` selector,
	// and branching on a canonical local measurably dropped this gate from it.
	if body.Target != nil {
		if k := trimString(body.Target.Kind); k != "" {
			if _, err := CanonicalTaskExecutorKind(k); err != nil {
				writeError(w, http.StatusBadRequest, "target.kind: "+err.Error())
				return
			}
		}
	}
	var outsourceTarget *TaskCreateTargetDTO
	if body.Target != nil && trimString(body.Target.Kind) == TaskExecutorOutsource {
		outsourceTarget = body.Target
	}

	typeKey := trimmedOrEmpty(body.TypeKey)
	executorKind := TaskExecutorStaff
	executorID := ""
	dedupeKey := ""
	manualAssigneeMemberID := ""
	var manualSpec *outsourceTypeSpec
	var warnings []string
	if typeKey != "" {
		manual, err := s.foldTaskManual(typeKey)
		if err != nil {
			internalError(w, err)
			return
		}
		if manual == nil {
			writeError(w, http.StatusNotFound,
				"task manual '"+typeKey+"' not found")
			return
		}
		fields, err := ParseManualFields(manual.Fields)
		if err != nil {
			internalError(w, err)
			return
		}
		normInputs, keyCollisions := NormalizeInputs(inputs)
		knownFieldNorms := make(map[string]bool, len(fields))
		for _, f := range fields {
			knownFieldNorms[normalizeFieldKey(f.Name)] = true
			v, ok := normInputs[normalizeFieldKey(f.Name)]
			missing := InputValueMissing(v, ok)
			if f.Required && missing {
				writeError(w, http.StatusBadRequest,
					"required input '"+f.Name+"' is missing")
				return
			}
			if f.IsKey && missing {
				writeError(w, http.StatusBadRequest,
					"identity key '"+f.Name+"' must not be empty")
				return
			}
		}
		var unknown []string
		for k := range inputs {
			if !knownFieldNorms[normalizeFieldKey(k)] {
				unknown = append(unknown, k)
			}
		}
		sort.Strings(unknown)
		for _, k := range unknown {
			warnings = append(warnings,
				"unknown input field '"+k+"' (not defined in manual '"+typeKey+"')")
		}
		for _, k := range keyCollisions {
			warnings = append(warnings,
				"duplicate input field '"+k+"' (folds onto another provided field; ignored)")
		}
		dedupeKey = DedupeKeyValue(fields, inputs)
		assignee, err := manualAssignee(*manual)
		if err != nil {
			internalError(w, err)
			return
		}
		kind, _ := assignee["kind"].(string)
		memberID, _ := assignee["member_id"].(string)
		switch {
		case kind == TaskExecutorOutsource:
			executorKind = TaskExecutorOutsource
			manualSpec = outsourceSpecOf(*manual)
		case kind == TaskExecutorStaff && memberID != "":
			executorID = memberID
			manualAssigneeMemberID = memberID
		}
	}
	var dispatch dispatchSpec
	if outsourceTarget != nil {
		executorKind = TaskExecutorOutsource
		executorID = ""
		if outsourceTarget.Runtime != nil {
			dispatch.Runtime = string(*outsourceTarget.Runtime)
			if !ValidRuntime(dispatch.Runtime) {
				writeError(w, http.StatusBadRequest,
					"target.runtime must be 'claude' or 'codex'")
				return
			}
		}
		dispatch.Model = trimmedOrEmpty(outsourceTarget.Model)
		dispatch.Effort = trimmedOrEmpty(outsourceTarget.Effort)
		if dispatch.Effort != "" && !validEffort(dispatch.Effort) {
			writeError(w, http.StatusBadRequest,
				"target.effort must be one of low, medium, high, xhigh, max")
			return
		}
		dispatch.Machine = trimmedOrEmpty(outsourceTarget.Machine)
		if dispatch.Machine != "" {
			if _, err := s.resolveMachine(dispatch.Machine); err != nil {
				writeResolveError(w, err, "machine", dispatch.Machine)
				return
			}
		}
	}
	if executorKind == TaskExecutorStaff && executorID == "" {
		executorID = trimmedOrEmpty(body.ExecutorMemberId)
		if executorID == "" {
			what := "an ad-hoc task"
			if typeKey != "" {
				what = "a type with no manual assignee"
			}
			writeError(w, http.StatusBadRequest,
				"executor_member_id is required for "+what)
			return
		}
	}

	// Before dedupe on purpose: a caller who may not create must never receive the
	// existing task.
	caller, err := taskCallerOf(s.dal.GetMember, r)
	if err != nil {
		internalError(w, err)
		return
	}
	if code, reason := authorizeTaskCreate(caller,
		executorKind == TaskExecutorOutsource, manualAssigneeMemberID, executorID); reason != "" {
		writeError(w, code, reason)
		return
	}
	if executorKind == TaskExecutorOutsource {
		dispatch = inheritDispatchSpec(dispatch, manualSpec, caller.member)
	}

	writeDeduped := func(existing Task) {
		title, status := existing.Title, existing.Status
		writeJSON(w, http.StatusOK, taskCreateResultDTO{
			TaskID:       existing.ID,
			ExecutorKind: existing.ExecutorKind,
			ExecutorID:   existing.ExecutorID,
			Deduped:      true,
			Title:        &title,
			Status:       &status,
			Warnings:     warnings,
		})
	}
	if dedupeKey != "" {
		existing, err := s.dal.FindOpenTaskByDedupe(typeKey, dedupeKey)
		if err != nil {
			internalError(w, err)
			return
		}
		if existing != nil {
			writeDeduped(*existing)
			return
		}
	}

	now := nowSecs()
	t := Task{
		TypeKey:             typeKey,
		Title:               title,
		DedupeKey:           dedupeKey,
		Inputs:              inputs,
		Description:         strOrEmpty(body.Description),
		Status:              TaskStatusNotStarted,
		Priority:            priority,
		ExecutorKind:        executorKind,
		ExecutorID:          executorID,
		OutsourceRuntime:    dispatch.Runtime,
		OutsourceModel:      dispatch.Model,
		OutsourceEffort:     dispatch.Effort,
		OutsourceMachine:    dispatch.Machine,
		OutsourceDispatched: outsourceTarget != nil,
		CreatorID:           currentActor(r),
		CreatedTS:           now,
		UpdatedTS:           now,
		DueTs:               due,
		DueSoonLeadMinutes:  dueLead,
	}
	trigger := requestTrigger(r)

	// The gate runs inside the minting transaction (it needs the minted id), so
	// anything it needs from the DB is resolved out here: a read through the DAL
	// inside it would come from the read pool at another moment than the
	// transaction, and a lock taken inside it is refused.
	var gateDenied string
	var precheck func(id string) error
	if outsourceTarget != nil {
		principal := s.principalOfRequest(r)
		var initiator *Member
		if principal != principalOwner {
			initiator, _ = s.dal.GetMember(currentActor(r))
		}
		issuedBy := currentActor(r)
		precheck = func(id string) error {
			gate, err := s.outsourceSpawnGate(outsourceGateRequest{
				PrincipalClass: principal, Initiator: initiator, TaskID: id,
				Runtime: dispatch.Runtime, Model: dispatch.Model,
				Effort: dispatch.Effort, Machine: dispatch.Machine,
				IssuedBy: issuedBy,
			})
			if err != nil {
				return err
			}
			if gate.Decision == gateDeny {
				gateDenied = gate.Reason
				return errOutsourceGateDenied
			}
			return nil
		}
	}

	// The dedupe probe runs again in the transaction that mints: two creates for
	// one dedupe key both passed the probe above.
	var existing *Task
	err = s.dal.inTx(func(tx *writeTx) error {
		if dedupeKey != "" {
			found, err := findOpenTaskByDedupeOn(tx, typeKey, dedupeKey)
			if err != nil || found != nil {
				existing = found
				return err
			}
		}
		created, err := createTaskMintingIDOn(tx, t, precheck)
		if err == nil {
			t = created
		}
		return err
	})
	if err == nil && existing != nil {
		writeDeduped(*existing)
		return
	}
	if err != nil {
		if errors.Is(err, errOutsourceGateDenied) {
			writeError(w, http.StatusForbidden,
				"not permitted to hand a task to an outsource member: "+gateDenied)
			return
		}
		internalError(w, err)
		return
	}
	s.publishTask(t, trigger)
	if t.ExecutorKind == TaskExecutorOutsource {
		s.outsourceTickNow()
	}
	// No title/status on a fresh create (owner ruling 2026-09-05: 「自己發送出去的內容
	// … 不應該再回傳回來」); only the dedupe branch returns them.
	writeJSON(w, http.StatusOK, taskCreateResultDTO{
		TaskID:       t.ID,
		ExecutorKind: t.ExecutorKind,
		ExecutorID:   t.ExecutorID,
		Deduped:      false,
		Warnings:     warnings,
	})
}

func (s *apiServer) HandleSubmitTaskPlanApiTasksTaskIdPlanPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskPlanDTO
	if !decodeJSONBodyRequired(w, r, &body, "steps") {
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	var fresh []TaskStep
	for _, ps := range body.Steps {
		name := trimString(ps.Name)
		if name == "" {
			writeError(w, http.StatusBadRequest, "step name must not be blank")
			return
		}
		if strings.TrimSpace(ps.Dod) == "" {
			writeError(w, http.StatusBadRequest,
				"step '"+name+"' must have a non-empty definition of done")
			return
		}
		isGate := ps.IsGate != nil && *ps.IsGate
		fresh = append(fresh, TaskStep{
			ID:            "ts-" + newHexID(12),
			Name:          name,
			DoD:           ps.Dod,
			Status:        StepStatusPending,
			ParallelGroup: trimmedOrEmpty(ps.ParallelGroup),
			IsGate:        isGate,
		})
	}
	now := nowSecs()
	var saved Task
	var steps []TaskStep
	var arrived bool
	err = s.dal.inTx(func(tx *writeTx) error {
		t, err := openTaskToDriveOn(tx, r, taskId)
		if err != nil {
			return err
		}
		retainIDs, freezeIDs, add, err := planStepsOn(tx, t.ID, fresh)
		if err != nil {
			return err
		}
		if steps, err = replaceTaskStepsOn(tx, t.ID, retainIDs, freezeIDs, now, add); err != nil {
			return err
		}
		if arrived, err = persistDerivedTaskOn(tx, t, now); err != nil {
			return err
		}
		saved = *t
		return nil
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.announceDerivedTask(saved, arrived, requestTrigger(r))
	done, total := TaskProgress(steps)
	writeJSON(w, http.StatusOK, taskPlanReceiptDTO{
		TaskID: saved.ID, StepsTotal: len(steps),
		ProgressDone: done, ProgressTotal: total,
		ReadyForDoneNote: readyForDoneNote(arrived),
	})
}

// planStepsOn decides submit_plan's rows from the plan as it stands in q: which
// unfinished rows survive (a settled card keeps its question on the record) and
// which submitted steps are new.
func planStepsOn(q sqlReader, taskID string, fresh []TaskStep) (retainIDs, freezeIDs []string, add []TaskStep, err error) {
	existing, err := listTaskStepsOn(q, taskID)
	if err != nil {
		return nil, nil, nil, err
	}
	// Dropped rows may still hold a waiting card; the card-hold release's step
	// guards make its later answer a no-op on the removed step.
	freshNames := map[string]bool{}
	for _, st := range fresh {
		freshNames[st.Name] = true
	}
	var kept []TaskStep
	keptNames := map[string]bool{}
	for _, st := range existing {
		switch {
		case st.Status == StepStatusDone:
			kept = append(kept, st)
			keptNames[st.Name] = true
		case st.Status == StepStatusSuperseded:
			kept = append(kept, st)
		default:
			settled, err := stepCardSettledOn(q, st)
			if err != nil {
				return nil, nil, nil, err
			}
			if !settled {
				continue
			}
			kept = append(kept, st)
			keptNames[st.Name] = true
			if freshNames[st.Name] {
				retainIDs = append(retainIDs, st.ID)
			} else {
				freezeIDs = append(freezeIDs, st.ID)
			}
		}
	}
	for _, st := range fresh {
		if keptNames[st.Name] {
			continue
		}
		add = append(add, st)
	}
	if len(kept)+len(add) == 0 {
		return nil, nil, nil, refuseInTx(http.StatusBadRequest,
			"a plan must have at least one step")
	}
	timeline := make([]TaskStep, 0, len(kept)+len(add))
	timeline = append(timeline, kept...)
	timeline = append(timeline, add...)
	if msg := ValidatePlanParallelShape(timeline, add); msg != "" {
		return nil, nil, nil, refuseInTx(http.StatusBadRequest, msg)
	}
	return retainIDs, freezeIDs, add, nil
}

func (s *apiServer) HandleMarkTaskDuplicatedApiTasksTaskIdMarkDuplicatedPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskMarkDuplicatedDTO
	if !decodeJSONBodyRequired(w, r, &body, "duplicate_of") {
		return
	}
	originalID := trimString(body.DuplicateOf)
	if originalID == "" {
		writeError(w, http.StatusUnprocessableEntity, "duplicate_of must not be blank")
		return
	}
	s.closeTask(w, r, taskId, TaskStatusDuplicated,
		func(member memberLookup, t Task) error {
			if !callerMayDriveTask(member, r, t) {
				return refuseInTx(http.StatusForbidden, taskActorRefusal)
			}
			return nil
		},
		func(q sqlRowQuerier, t *Task) error {
			if originalID == t.ID {
				return refuseInTx(http.StatusConflict,
					"a task cannot be marked a duplicate of itself")
			}
			original, err := getTaskOn(q, originalID)
			if err != nil {
				return err
			}
			if original == nil {
				return refuseInTx(http.StatusNotFound,
					"duplicate_of task '"+originalID+"' not found")
			}
			if original.Status == TaskStatusDuplicated {
				return refuseInTx(http.StatusConflict,
					"duplicate_of task '"+originalID+"' is itself a duplicate; point at the "+
						"final original it duplicates ("+original.DuplicateOf+")")
			}
			pointedAt, err := countTasksDuplicatingOriginalOn(q, t.ID)
			if err != nil {
				return err
			}
			if pointedAt > 0 {
				return refuseInTx(http.StatusConflict,
					"task '"+t.ID+"' is already the original of another duplicate; it "+
						"cannot itself be marked duplicated")
			}
			t.DuplicateOf = originalID
			t.WaitingReason = ""
			return nil
		})
}

func (s *apiServer) HandleUpdateTaskStepStatusApiTasksTaskIdStepsStepIdStatusPost(w http.ResponseWriter, r *http.Request, taskId string, stepId string) {
	var body TaskStepStatusUpdateDTO
	if !decodeJSONBodyRequired(w, r, &body, "status") {
		return
	}
	status := trimString(body.Status)
	if !ValidStepStatus(status) {
		writeError(w, http.StatusBadRequest,
			"status must be one of pending, in_progress, waiting_owner, waiting_external, done, superseded")
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	step, err := s.dal.GetTaskStep(stepId)
	if err != nil {
		internalError(w, err)
		return
	}
	if step == nil || step.TaskID != taskId {
		writeError(w, http.StatusNotFound, "step '"+stepId+"' not found")
		return
	}
	if status == StepStatusWaitingOwner {
		writeError(w, http.StatusBadRequest,
			"waiting_owner is not an agent-reportable status; a step enters it only "+
				"by opening a reply card (create_reply_card with linked_task)")
		return
	}
	if status == StepStatusSuperseded {
		writeError(w, http.StatusBadRequest,
			"superseded is not agent-reportable; the server freezes a replaced "+
				"step itself when a new plan is submitted (submit_plan)")
		return
	}
	if err := stepTransitionRefusal(*step, status); err != nil {
		writeTxError(w, err)
		return
	}
	reason := ""
	if status == StepStatusWaitingExternal {
		reason = trimmedOrEmpty(body.WaitingReason)
		if reason == "" {
			writeError(w, http.StatusUnprocessableEntity,
				"waiting_reason is required when reporting waiting_external")
			return
		}
	}
	now := nowSecs()
	var savedTask Task
	var savedStep TaskStep
	var arrived, unchanged bool
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := openTaskToDriveOn(tx, r, taskId)
		if err != nil {
			return err
		}
		st, err := getTaskStepOn(tx, stepId)
		if err != nil {
			return err
		}
		if st == nil || st.TaskID != taskId {
			return refuseInTx(http.StatusNotFound, "step '"+stepId+"' not found")
		}
		if err := stepTransitionRefusal(*st, status); err != nil {
			return err
		}
		if st.Status == status && st.WaitingReason == reason {
			unchanged = true
			savedTask, savedStep = *cur, *st
			return nil
		}
		st.WaitingReason = reason
		st.Status = status
		if (status == StepStatusInProgress || status == StepStatusWaitingExternal) && st.StartedTS == 0 {
			st.StartedTS = now
		}
		if status == StepStatusDone {
			st.FinishedTS = now
		}
		if err := putTaskStepOn(tx, *st); err != nil {
			return err
		}
		steps, err := listTaskStepsOn(tx, cur.ID)
		if err != nil {
			return err
		}
		arrived = rederiveTask(cur, steps, now)
		if err := putTaskOn(tx, *cur, taskWriteUpsert); err != nil {
			return err
		}
		savedTask, savedStep = *cur, *st
		return nil
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	if !unchanged {
		s.announceDerivedTask(savedTask, arrived, requestTrigger(r))
	}
	s.writeTaskStepStatusReceipt(w, savedTask, savedStep, arrived)
}

func stepTransitionRefusal(step TaskStep, status string) error {
	if CanAgentStepTransition(step.Status, status) {
		return nil
	}
	return refuseInTx(http.StatusConflict,
		"illegal step transition '"+step.Status+"' -> '"+status+"'")
}

// prepareStepHeldByCardOn writes nothing: the step and task must commit in the
// same transaction as the card and its companion message
// (putReplyCardWithChatStepAndTaskOn) — a card without its hold once answered 500
// and made the asker open a second card.
func prepareStepHeldByCardOn(
	q sqlQuerier, t *Task, step *TaskStep, cardID string, now float64,
) (*Task, error) {
	step.Status = StepStatusWaitingOwner
	step.ReplyCardID = cardID
	step.IsGate = true
	if step.StartedTS == 0 {
		step.StartedTS = now
	}
	if TaskIsTerminal(t.Status) {
		return nil, nil
	}
	steps, err := listTaskStepsOn(q, t.ID)
	if err != nil {
		return nil, err
	}
	for i := range steps {
		if steps[i].ID == step.ID {
			steps[i] = *step
		}
	}
	// Not rederiveTask: a waiting_owner step always derives the task to
	// waiting_owner, so no ready_for_done arrival can happen here.
	RecomputeTaskStatus(t, steps)
	t.UpdatedTS = now
	return t, nil
}

func (s *apiServer) HandleSetTaskDepsApiTasksTaskIdDepsPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskDepsDTO
	if !decodeJSONBodyRequired(w, r, &body, "blocked_by") {
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayDriveTask(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskIsTerminal(t.Status) {
		writeError(w, http.StatusConflict, taskAlreadyClosedRefusal(*t))
		return
	}
	now := nowSecs()
	var saved Task
	err = s.dal.inTx(func(tx *writeTx) error {
		cur, err := openTaskToDriveOn(tx, r, t.ID)
		if err != nil {
			return err
		}
		seen := map[string]bool{}
		var blockedBy []string
		for _, raw := range body.BlockedBy {
			id := trimString(raw)
			if id == "" || seen[id] {
				continue
			}
			if id == cur.ID {
				return refuseInTx(http.StatusUnprocessableEntity,
					"a task cannot block on itself")
			}
			blocker, err := getTaskOn(tx, id)
			if err != nil {
				return err
			}
			if blocker == nil {
				return refuseInTx(http.StatusUnprocessableEntity,
					"unknown blocking task '"+id+"'")
			}
			seen[id] = true
			blockedBy = append(blockedBy, id)
		}
		if err := replaceTaskDepsOn(tx, cur.ID, blockedBy); err != nil {
			return err
		}
		cur.UpdatedTS = now
		saved = *cur
		return putTaskOn(tx, *cur, taskWriteUpsert)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishTask(saved, requestTrigger(r))
	s.writeTaskWriteReceipt(w, saved)
}

// The caps bind NEW writes only (owner ruling c-0d0a576f68af: 「舊資料不截斷」):
// migrated rows can hold descriptions over 256 and empty names (the wire name is
// derived at read time).
const (
	artifactNameMaxChars        = 48
	artifactDescriptionMaxChars = 256
)

func artifactTextOrError(w http.ResponseWriter, namePtr, descPtr *string) (string, string, bool) {
	name := trimmedOrEmpty(namePtr)
	if n := utf8.RuneCountInString(name); n > artifactNameMaxChars {
		writeError(w, http.StatusBadRequest, "artifact name is "+
			strconv.Itoa(n)+" chars, over the "+
			strconv.Itoa(artifactNameMaxChars)+"-char limit")
		return "", "", false
	}
	description := trimmedOrEmpty(descPtr)
	if n := utf8.RuneCountInString(description); n > artifactDescriptionMaxChars {
		writeError(w, http.StatusBadRequest, "artifact description is "+
			strconv.Itoa(n)+" chars, over the "+
			strconv.Itoa(artifactDescriptionMaxChars)+"-char limit")
		return "", "", false
	}
	return name, description, true
}

func mintLinkTargetBlob(url string) (string, *ChatAttachment) {
	att := &ChatAttachment{
		ID:   "att-" + newHexID(12),
		Mime: linkTargetMime,
		Data: []byte(url),
	}
	return att.ID, att
}

func (s *apiServer) HandleAddTaskArtifactApiTasksTaskIdArtifactPost(w http.ResponseWriter, r *http.Request, taskId string) {
	var body TaskArtifactInputDTO
	if !decodeJSONBodyRequired(w, r, &body, "kind") {
		return
	}
	kind := trimString(body.Kind)
	if !ValidArtifactKind(kind) {
		writeError(w, http.StatusBadRequest,
			"kind must be one of file, image, link")
		return
	}
	name, description, ok := artifactTextOrError(w, &body.Name, body.Description)
	if !ok {
		return
	}
	if name == "" {
		writeError(w, http.StatusBadRequest,
			"name is required: give this deliverable a short display name")
		return
	}
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	if !callerMayEditTaskText(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return
	}
	if TaskRecordReadOnly(t.Status) {
		writeError(w, http.StatusConflict, taskFrozenDeliverablesRefusal(*t))
		return
	}
	art := TaskArtifact{
		ID:          "ta-" + newHexID(12),
		TaskID:      t.ID,
		Kind:        kind,
		Name:        name,
		Description: description,
		CreatedTS:   nowSecs(),
		CreatedBy:   currentActor(r),
	}
	var minted *ChatAttachment
	if kind == ArtifactKindLink {
		url := trimmedOrEmpty(body.Url)
		if url == "" {
			writeError(w, http.StatusBadRequest,
				"url is required for a link artifact")
			return
		}
		if refusal := artifactLinkURLRefusal(url); refusal != "" {
			writeError(w, http.StatusBadRequest, refusal)
			return
		}
		art.AttachmentID, minted = mintLinkTargetBlob(url)
	} else {
		attID := trimmedOrEmpty(body.AttachmentId)
		if attID == "" {
			writeError(w, http.StatusBadRequest,
				"attachment_id is required for a "+kind+" artifact")
			return
		}
		if isMemberAvatarAttachmentID(attID) {
			writeError(w, http.StatusBadRequest,
				"attachment '"+attID+"' is reserved for a member avatar")
			return
		}
		att, err := s.dal.GetChatAttachment(attID)
		if err != nil {
			internalError(w, err)
			return
		}
		if att == nil {
			writeError(w, http.StatusBadRequest,
				s.attachmentGoneText(attID, "attachment '"+attID+"' not found (upload it first via POST /api/chat/attachments)"))
			return
		}
		art.AttachmentID = attID
	}
	if err := s.dal.PutTaskArtifactMintingBlob(art, minted); err != nil {
		writeTxError(w, err)
		return
	}
	s.publishTask(*t, requestTrigger(r))
	s.writeTaskArtifactReceipt(w, *t, art.ID)
}

// DeleteTaskArtifact also drops every retained version and the blobs only they
// referenced; the live blob is kept (it may be shared with a chat message).
func (s *apiServer) HandleRemoveTaskArtifactApiTasksTaskIdArtifactArtifactIdDelete(w http.ResponseWriter, r *http.Request, taskId, artifactId string) {
	t, _, ok := s.artifactOnTask(w, r, taskId, artifactId, artifactWrite)
	if !ok {
		return
	}
	if _, err := s.dal.DeleteTaskArtifact(artifactId); err != nil {
		internalError(w, err)
		return
	}
	s.publishTask(*t, requestTrigger(r))
	s.writeTaskArtifactReceipt(w, *t, artifactId)
}

func taskFrozenDeliverablesRefusal(t Task) string {
	return "task '" + t.ID + "' is closed (" + t.Status +
		") — its deliverables are frozen"
}

// artifactAccess: the zero value is artifactWrite on purpose, so a call site that
// declares nothing gets the strict rules.
type artifactAccess int

const (
	artifactWrite artifactAccess = iota
	artifactRead
)

// artifactOnTask: artifactRead skips both the executor guard and the freeze on
// purpose (owner ruling, T-60) — list_task_artifacts already serves every row to
// any caller, so gating history would make two doors disagree. The write freeze
// binds admin/owner too (owner ruling 2026-07-25).
func (s *apiServer) artifactOnTask(
	w http.ResponseWriter, r *http.Request, taskID, artifactID string, access artifactAccess,
) (*Task, *TaskArtifact, bool) {
	t, err := s.resolveTask(taskID)
	if err != nil {
		writeResolveError(w, err, "task", taskID)
		return nil, nil, false
	}
	if access == artifactWrite && !callerMayEditTaskText(s.dal.GetMember, r, *t) {
		writeError(w, http.StatusForbidden, taskActorRefusal)
		return nil, nil, false
	}
	if access == artifactWrite && TaskRecordReadOnly(t.Status) {
		writeError(w, http.StatusConflict, taskFrozenDeliverablesRefusal(*t))
		return nil, nil, false
	}
	art, err := s.dal.GetTaskArtifact(artifactID)
	if err != nil {
		internalError(w, err)
		return nil, nil, false
	}
	if art == nil {
		writeError(w, http.StatusNotFound, "artifact '"+artifactID+"' not found")
		return nil, nil, false
	}
	if art.TaskID != t.ID {
		writeError(w, http.StatusBadRequest,
			"artifact '"+artifactID+"' does not belong to task '"+taskID+"'")
		return nil, nil, false
	}
	return t, art, true
}

func (s *apiServer) HandleReplaceTaskArtifactApiTasksTaskIdArtifactArtifactIdReplacePost(
	w http.ResponseWriter, r *http.Request, taskId, artifactId string,
) {
	var body TaskArtifactReplaceInputDTO
	if !decodeJSONBody(w, r, &body) {
		return
	}
	t, art, ok := s.artifactOnTask(w, r, taskId, artifactId, artifactWrite)
	if !ok {
		return
	}
	if kind := trimmedOrEmpty(body.Kind); kind != "" && kind != art.Kind {
		writeError(w, http.StatusBadRequest, artifactKindRefusal(art.Kind, kind))
		return
	}
	// Caps are checked only on a value actually sent, so a content swap never
	// refuses a migrated row whose stored text exceeds a cap. Some clients serialise
	// "" as omitted, so nothing here relies on "send blank to clear".
	name, description := art.Name, art.Description
	if body.Name != nil {
		v, _, ok := artifactTextOrError(w, body.Name, nil)
		if !ok {
			return
		}
		if v == "" {
			writeError(w, http.StatusBadRequest,
				"name cannot be blank: omit it to keep the name this deliverable already has")
			return
		}
		name = v
	}
	if body.Description != nil {
		_, v, ok := artifactTextOrError(w, nil, body.Description)
		if !ok {
			return
		}
		description = v
	}
	next := TaskArtifact{
		ID:          art.ID,
		TaskID:      art.TaskID,
		Kind:        art.Kind,
		Name:        name,
		Description: description,
		CreatedTS:   nowSecs(),
		CreatedBy:   currentActor(r),
	}
	var minted *ChatAttachment
	url, attID := trimmedOrEmpty(body.Url), trimmedOrEmpty(body.AttachmentId)
	if art.Kind == ArtifactKindLink {
		if attID != "" {
			writeError(w, http.StatusBadRequest,
				artifactKindRefusal(art.Kind, ArtifactKindFile))
			return
		}
		if url == "" {
			writeError(w, http.StatusBadRequest,
				"url is required for a link artifact")
			return
		}
		if refusal := artifactLinkURLRefusal(url); refusal != "" {
			writeError(w, http.StatusBadRequest, refusal)
			return
		}
		next.AttachmentID, minted = mintLinkTargetBlob(url)
	} else {
		if url != "" {
			writeError(w, http.StatusBadRequest,
				artifactKindRefusal(art.Kind, ArtifactKindLink))
			return
		}
		if attID == "" {
			writeError(w, http.StatusBadRequest,
				"attachment_id is required for a "+art.Kind+" artifact")
			return
		}
		if isMemberAvatarAttachmentID(attID) {
			writeError(w, http.StatusBadRequest,
				"attachment '"+attID+"' is reserved for a member avatar")
			return
		}
		att, err := s.dal.GetChatAttachment(attID)
		if err != nil {
			internalError(w, err)
			return
		}
		if att == nil {
			writeError(w, http.StatusBadRequest,
				s.attachmentGoneText(attID, "attachment '"+attID+"' not found (upload it first via POST /api/chat/attachments)"))
			return
		}
		next.AttachmentID = attID
	}
	replaced, err := s.dal.ReplaceTaskArtifactMintingBlob(next, minted)
	if err != nil {
		writeTxError(w, err)
		return
	}
	if !replaced {
		writeError(w, http.StatusNotFound, "artifact '"+artifactId+"' not found")
		return
	}
	s.publishTask(*t, requestTrigger(r))
	s.writeTaskArtifactReplaceReceipt(w, *t, art.ID)
}

func (s *apiServer) writeTaskArtifactReplaceReceipt(w http.ResponseWriter, t Task, artifactID string) {
	versions, err := s.dal.ListTaskArtifactHistory(artifactID)
	if err != nil {
		internalError(w, err)
		return
	}
	count, err := s.dal.CountTaskArtifacts(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, taskArtifactReplaceReceiptDTO{
		TaskID: t.ID, ArtifactID: artifactID, ArtifactCount: count,
		VersionCount: len(versions) + 1,
	})
}

const artifactURLMaxChars = 2048

// artifactLinkURLSchemes is a whitelist because the cockpit renders the url as an
// href the owner clicks. `http` is load-bearing: production held 6 live http link
// artifacts (measured 2026-09-06), and replace re-validates the url on every call,
// so dropping it would make those rows uneditable. Re-measure before tightening.
var artifactLinkURLSchemes = []string{"https://", "http://"}

// artifactLinkURLRefusal is deliberately not in the DAL: task_artifact_history's
// INSERT carries the stored AttachmentID DB→DB, so a DAL guard would block
// retaining a legacy row's version. Existing rows are not backfilled, so a read
// can return a url a write now refuses.
func artifactLinkURLRefusal(url string) string {
	lower := strings.ToLower(url)
	ok := false
	for _, scheme := range artifactLinkURLSchemes {
		if strings.HasPrefix(lower, scheme) {
			ok = true
			break
		}
	}
	if !ok {
		return "url must start with https:// or http://"
	}
	if n := utf8.RuneCountInString(url); n > artifactURLMaxChars {
		return "url is " + strconv.Itoa(n) + " chars, over the " +
			strconv.Itoa(artifactURLMaxChars) + "-char limit"
	}
	return ""
}

func artifactKindRefusal(currentKind, askedKind string) string {
	return "artifact kind cannot change across versions: this artifact is a " +
		currentKind + " and the replacement asks for a " + askedKind +
		" — un-pin it and register a new artifact instead"
}

func (s *apiServer) HandleListTaskArtifactHistoryApiTasksTaskIdArtifactArtifactIdHistoryGet(
	w http.ResponseWriter, r *http.Request, taskId, artifactId string,
) {
	_, art, ok := s.artifactOnTask(w, r, taskId, artifactId, artifactRead)
	if !ok {
		return
	}
	versions, err := s.dal.ListTaskArtifactHistory(art.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	ids := make([]string, len(versions))
	for i, v := range versions {
		ids[i] = v.AttachmentID
	}
	blobOf, err := s.artifactBlobs(ids)
	if err != nil {
		internalError(w, err)
		return
	}
	out := make([]taskArtifactVersionDTO, 0, len(versions))
	for _, v := range versions {
		att, deleted, err := blobOf(v.AttachmentID)
		if err != nil {
			internalError(w, err)
			return
		}
		dto := newTaskArtifactVersionDTO(v, att)
		if dto.Deleted = deleted; deleted != nil {
			dto.URL = ""
		}
		out = append(out, dto)
	}
	writeJSON(w, http.StatusOK, out)
}
