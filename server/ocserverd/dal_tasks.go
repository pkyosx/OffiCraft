package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

type Task struct {
	ID                 string
	TypeKey            string
	Title              string
	DedupeKey          string
	Inputs             map[string]any
	Description        string
	Status             string
	Lock               string
	Priority           string
	ExecutorKind       string
	ExecutorID         string
	CreatorID          string
	WaitingReason      string
	CreatedTS          float64
	UpdatedTS          float64
	ClosedTS           float64
	DuplicateOf        string
	ReassignedFrom     string
	ReassignedFromKind string
	HandoverNote       string
	HandoverNoteTS     float64
	HandoverNoteBy     string
	// Outsource* carry one of two meanings, told apart ONLY by OutsourceDispatched:
	// dispatched (explicit target.kind=outsource on create/reassign) is the
	// authoritative spec, which the scheduler mints from ahead of the type manual's
	// assignee spec and without its own spawn gate; not dispatched is a create-time
	// snapshot of the creator's runtime/model/effort/machine, consulted only for
	// fields the live manual leaves unset. Non-empty columns alone do not imply a
	// dispatch.
	OutsourceRuntime    string
	OutsourceModel      string
	OutsourceEffort     string
	OutsourceMachine    string
	OutsourceDispatched bool
	// FrozenBy is the verified sub (wireOwnerID for the owner) of whoever set
	// Priority=frozen; '' when not frozen.
	FrozenBy string
	// KickoffNotifiedTo is VESTIGIAL: the kickoff notice it de-duplicated was
	// withdrawn provisionally (owner rc-a4f6a7f8cd71) and nothing writes it; the
	// column stays so the seam can be restored. A non-empty value is a fossil, not
	// an outstanding notice. Restoring the seam means CLEARING this column first:
	// fossils sit at stamp == executor, so a restored check would swallow the first
	// kickoff of exactly the previously notified tasks.
	KickoffNotifiedTo string
	// ForcedDoneBy is stamped on EVERY force_task_done close and is what marks a
	// close as forced; ForcedDoneReason is optional (owner rc-a92a6252c3bd), so an
	// empty reason does not mean "not forced". Both are '' on every other close,
	// mark_task_done included.
	ForcedDoneBy     string
	ForcedDoneReason string
	// ReadyForDoneVisits counts ARRIVALS in ready_for_done (a task leaves it when a
	// step is added). The 〈任務可結案〉 notice prints it so a second arrival does not
	// read as a duplicate delivery. 0 on pre-column rows.
	ReadyForDoneVisits int
	// DueTs is epoch seconds; 0 means no due date (the wire answers null).
	DueTs float64
	// DueSoonLeadMinutes is how many minutes before DueTs the task counts as due soon;
	// 0 means the workspace setting applies (the wire answers null).
	DueSoonLeadMinutes int
}

const taskColumns = `id, type_key, title, dedupe_key, inputs, description,
	status, lock, priority, executor_kind, executor_id, creator_id, waiting_reason,
	created_ts, updated_ts, closed_ts, duplicate_of,
	reassigned_from, reassigned_from_kind,
	handover_note, handover_note_ts, handover_note_by,
	outsource_runtime, outsource_model, outsource_effort, outsource_machine,
	outsource_dispatched,
	frozen_by, kickoff_notified_to,
	forced_done_by, forced_done_reason, ready_for_done_visits,
	due_ts, due_soon_lead_minutes`

// sqlTaskTerminalStatuses is kept in one place so a new terminal state updates
// every open-task filter at once.
const sqlTaskTerminalStatuses = `'done', 'terminated', 'duplicated'`

const sqlOpenTaskDueFacts = `SELECT due_ts, due_soon_lead_minutes FROM task
	WHERE status NOT IN (` + sqlTaskTerminalStatuses + `)`

func scanTask(row interface{ Scan(...any) error }) (Task, error) {
	var t Task
	var inputs string
	var dispatched int
	err := row.Scan(
		&t.ID, &t.TypeKey, &t.Title, &t.DedupeKey, &inputs, &t.Description,
		&t.Status, &t.Lock, &t.Priority, &t.ExecutorKind, &t.ExecutorID, &t.CreatorID,
		&t.WaitingReason,
		&t.CreatedTS, &t.UpdatedTS, &t.ClosedTS, &t.DuplicateOf,
		&t.ReassignedFrom, &t.ReassignedFromKind,
		&t.HandoverNote, &t.HandoverNoteTS, &t.HandoverNoteBy,
		&t.OutsourceRuntime, &t.OutsourceModel, &t.OutsourceEffort, &t.OutsourceMachine,
		&dispatched,
		&t.FrozenBy,
		&t.KickoffNotifiedTo,
		&t.ForcedDoneBy, &t.ForcedDoneReason, &t.ReadyForDoneVisits,
		&t.DueTs, &t.DueSoonLeadMinutes,
	)
	if err != nil {
		return Task{}, err
	}
	t.OutsourceDispatched = dispatched != 0
	if err := json.Unmarshal([]byte(inputs), &t.Inputs); err != nil {
		return Task{}, fmt.Errorf("task %s: bad inputs JSON: %w", t.ID, err)
	}
	return t, nil
}

func (d *DAL) listTasksWhere(where string, args ...any) ([]Task, error) {
	rows, err := d.rdb.Query(
		`SELECT `+taskColumns+` FROM task WHERE `+where+` ORDER BY created_ts, rowid`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (d *DAL) ListOpenTasks() ([]Task, error) {
	return d.listTasksWhere(`status NOT IN (` + sqlTaskTerminalStatuses + `)`)
}

// ListOpenOrReassigningTasks includes closed tasks that still carry the lock:
// databases written by older binaries hold them, and the handover-timeout
// reaper has to see them.
func (d *DAL) ListOpenOrReassigningTasks() ([]Task, error) {
	return d.listTasksWhere(
		`status NOT IN (`+sqlTaskTerminalStatuses+`) OR lock = ?`, TaskLockReassigning)
}

// TaskListRow is a task without its long texts, which no list shows.
type TaskListRow struct {
	ID                 string
	TypeKey            string
	Title              string
	DedupeKey          string
	Status             string
	Lock               string
	Priority           string
	ExecutorKind       string
	ExecutorID         string
	CreatorID          string
	WaitingReason      string
	CreatedTS          float64
	UpdatedTS          float64
	ClosedTS           float64
	DuplicateOf        string
	ReassignedFrom     string
	ReassignedFromKind string
	DueTs              float64
	DueSoonLeadMinutes int
}

const taskListRowColumns = `id, type_key, title, dedupe_key,
	status, lock, priority, executor_kind, executor_id, creator_id, waiting_reason,
	created_ts, updated_ts, closed_ts, duplicate_of,
	reassigned_from, reassigned_from_kind,
	due_ts, due_soon_lead_minutes`

// taskListFilter is ANDed; a zero field does not narrow.
type taskListFilter struct {
	Open   bool
	HasDue bool
	Status string
	// TypeKey is a stored type_key; Types are taskTypeKeyOf keys.
	TypeKey string
	// Executor is a member id, "outsource" (every outsource task) or
	// "unassigned"; Executors are taskExecutorKeyOf keys, where "outsource"
	// leaves the unassigned ones out.
	Executor  string
	Statuses  []string
	Types     []string
	Executors []string
	IDs       []string
}

// The SQL twins of taskTypeKeyOf and taskExecutorKeyOf; keep each pair agreeing.
const (
	sqlTaskTypeKey     = `CASE type_key WHEN '' THEN '` + taskTypeAdhoc + `' ELSE type_key END`
	sqlTaskExecutorKey = `CASE WHEN executor_kind = '` + TaskExecutorStaff + `' THEN executor_id
		WHEN executor_id = '' THEN '` + taskExecutorUnassigned + `'
		ELSE '` + TaskExecutorOutsource + `' END`
)

// sqlInJSONList takes one jsonList argument, so the number of values never
// meets SQLite's limit on bound parameters.
const sqlInJSONList = ` IN (SELECT value FROM json_each(?))`

func jsonList(values []string) (string, error) {
	blob, err := json.Marshal(values)
	return string(blob), err
}

func (f taskListFilter) where() (string, []any, error) {
	conds, args := []string{`1`}, []any{}
	add := func(cond string, condArgs ...any) {
		conds = append(conds, cond)
		args = append(args, condArgs...)
	}
	if f.Open {
		add(`status NOT IN (` + sqlTaskTerminalStatuses + `)`)
	}
	if f.HasDue {
		add(`due_ts > 0`)
	}
	if f.Status != "" {
		add(`status = ?`, f.Status)
	}
	if f.TypeKey != "" {
		add(`type_key = ?`, f.TypeKey)
	}
	switch f.Executor {
	case "":
	case TaskExecutorOutsource:
		add(`executor_kind = ?`, TaskExecutorOutsource)
	case taskExecutorUnassigned:
		add(`executor_kind = ? AND executor_id = ''`, TaskExecutorOutsource)
	default:
		add(`executor_id = ?`, f.Executor)
	}
	for _, axis := range []struct {
		cond   string
		values []string
	}{
		{`id` + sqlInJSONList, f.IDs},
		{sqlTaskTypeKey + sqlInJSONList, f.Types},
		{sqlTaskExecutorKey + sqlInJSONList, f.Executors},
		{taskStatusesCond(f.Statuses), f.Statuses},
	} {
		if len(axis.values) == 0 {
			continue
		}
		list, err := jsonList(axis.values)
		if err != nil {
			return "", nil, err
		}
		add(axis.cond, list)
	}
	return strings.Join(conds, ` AND `), args, nil
}

// taskStatusesCond accepts `reassigning` (a lock, not a status) because the
// cockpit's 狀態 dropdown lists 轉派中 and its default view ticks it. The single
// ?status= param is not widened: that is frozen wire a live client sends. The
// lock counts only while open: databases written by older binaries hold closed
// tasks that still carry lock=reassigning.
func taskStatusesCond(statuses []string) string {
	cond := `status` + sqlInJSONList
	if !slices.Contains(statuses, TaskStatusFilterReassigning) {
		return cond
	}
	return `(` + cond + ` OR (lock = '` + TaskLockReassigning + `'
		AND status NOT IN (` + sqlTaskTerminalStatuses + `)))`
}

func (d *DAL) ListTaskRows(f taskListFilter) ([]TaskListRow, error) {
	where, args, err := f.where()
	if err != nil {
		return nil, err
	}
	rows, err := d.rdb.Query(
		`SELECT `+taskListRowColumns+` FROM task WHERE `+where+` ORDER BY created_ts, rowid`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TaskListRow{}
	for rows.Next() {
		var t TaskListRow
		if err := rows.Scan(
			&t.ID, &t.TypeKey, &t.Title, &t.DedupeKey,
			&t.Status, &t.Lock, &t.Priority, &t.ExecutorKind, &t.ExecutorID, &t.CreatorID,
			&t.WaitingReason,
			&t.CreatedTS, &t.UpdatedTS, &t.ClosedTS, &t.DuplicateOf,
			&t.ReassignedFrom, &t.ReassignedFromKind,
			&t.DueTs, &t.DueSoonLeadMinutes,
		); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// TaskRowsByID leaves out the ids no task has.
func (d *DAL) TaskRowsByID(ids []string) (map[string]TaskListRow, error) {
	byID := map[string]TaskListRow{}
	if len(ids) == 0 {
		return byID, nil
	}
	rows, err := d.ListTaskRows(taskListFilter{IDs: ids})
	if err != nil {
		return nil, err
	}
	for _, t := range rows {
		byID[t.ID] = t
	}
	return byID, nil
}

// taskDueFact is what the task count needs from one open task.
type taskDueFact struct {
	DueTs              float64
	DueSoonLeadMinutes int
}

// TaskCountFacts answers the whole population's size and the due facts of the
// open tasks only, so the count never loads closed rows (they outnumber open
// ones by far on a long-lived station).
func (d *DAL) TaskCountFacts() (int, []taskDueFact, error) {
	var total int
	if err := d.rdb.QueryRow(`SELECT COUNT(*) FROM task`).Scan(&total); err != nil {
		return 0, nil, err
	}
	rows, err := d.rdb.Query(sqlOpenTaskDueFacts)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()
	open := []taskDueFact{}
	for rows.Next() {
		var f taskDueFact
		if err := rows.Scan(&f.DueTs, &f.DueSoonLeadMinutes); err != nil {
			return 0, nil, err
		}
		open = append(open, f)
	}
	return total, open, rows.Err()
}

func (d *DAL) GetTask(id string) (*Task, error) { return getTaskOn(d.rdb, id) }

func getTaskOn(q sqlRowQuerier, id string) (*Task, error) {
	row := q.QueryRow(`SELECT `+taskColumns+` FROM task WHERE id = ?`, id)
	t, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// FindOpenTaskByDedupe is the create_task dedupe probe: terminal tasks never
// block a reopen (kyle ruling H2).
func (d *DAL) FindOpenTaskByDedupe(typeKey, dedupeKey string) (*Task, error) {
	return findOpenTaskByDedupeOn(d.rdb, typeKey, dedupeKey)
}

func findOpenTaskByDedupeOn(q sqlRowQuerier, typeKey, dedupeKey string) (*Task, error) {
	row := q.QueryRow(`
		SELECT `+taskColumns+` FROM task
		WHERE type_key = ? AND dedupe_key = ?
		  AND status NOT IN (`+sqlTaskTerminalStatuses+`)
		ORDER BY created_ts LIMIT 1`, typeKey, dedupeKey)
	t, err := scanTask(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func (d *DAL) ListOpenTasksByExecutor(executorID string, limit int) ([]Task, error) {
	rows, err := d.rdb.Query(`
		SELECT `+taskColumns+` FROM task
		WHERE executor_id = ? AND status NOT IN (`+sqlTaskTerminalStatuses+`)
		ORDER BY updated_ts DESC, created_ts DESC LIMIT ?`, executorID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (d *DAL) CountOpenTasksByExecutor(executorID string) (int, error) {
	var n int
	err := d.rdb.QueryRow(`
		SELECT COUNT(*) FROM task
		WHERE executor_id = ? AND status NOT IN (`+sqlTaskTerminalStatuses+`)`,
		executorID).Scan(&n)
	return n, err
}

func (d *DAL) CountOpenTasksOfType(typeKey string) (int, error) {
	var n int
	err := d.rdb.QueryRow(`
		SELECT COUNT(*) FROM task
		WHERE type_key = ? AND status NOT IN (`+sqlTaskTerminalStatuses+`)`,
		typeKey).Scan(&n)
	return n, err
}

// countTasksDuplicatingOriginalOn backs mark_task_duplicated's chain guard: a task
// that is already an original cannot itself be marked duplicated. With the
// "target is not itself duplicated" check (api_tasks.go) this keeps duplicate_of
// depth-1, so the cockpit link resolves in one hop.
func countTasksDuplicatingOriginalOn(q sqlRowQuerier, originalID string) (int, error) {
	var n int
	err := q.QueryRow(
		`SELECT COUNT(*) FROM task WHERE duplicate_of = ?`, originalID).Scan(&n)
	return n, err
}

func (d *DAL) PutTask(t Task) error { return putTaskOn(d.wdb, t, taskWriteUpsert) }

type taskWriteMode int

const (
	taskWriteUpsert taskWriteMode = iota

	// taskWriteInsertOnly is CreateTaskMintingID's mode: a freshly minted id that
	// already exists means task_id_seq handed a number out twice, and the INSERT
	// must fail on the primary key. With the conflict clause the mint silently
	// overwrote the earlier task and still answered 200 (measured: a row lost).
	taskWriteInsertOnly
)

func putTaskOn(ex sqlExecer, t Task, mode taskWriteMode) error {
	inputs := t.Inputs
	if inputs == nil {
		inputs = map[string]any{}
	}
	blob, err := json.Marshal(inputs)
	if err != nil {
		return err
	}
	dispatched := 0
	if t.OutsourceDispatched {
		dispatched = 1
	}
	stmt := `
		INSERT INTO task (` + taskColumns + `)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
	if mode == taskWriteUpsert {
		stmt += taskUpsertConflictClause
	}
	_, err = ex.Exec(stmt,
		t.ID, t.TypeKey, t.Title, t.DedupeKey, string(blob), t.Description,
		t.Status, t.Lock, t.Priority, t.ExecutorKind, t.ExecutorID, t.CreatorID,
		t.WaitingReason,
		t.CreatedTS, t.UpdatedTS, t.ClosedTS, t.DuplicateOf,
		t.ReassignedFrom, t.ReassignedFromKind,
		t.HandoverNote, t.HandoverNoteTS, t.HandoverNoteBy,
		NormalizeRuntime(t.OutsourceRuntime),
		t.OutsourceModel, t.OutsourceEffort, t.OutsourceMachine,
		dispatched,
		t.FrozenBy,
		t.KickoffNotifiedTo,
		t.ForcedDoneBy, t.ForcedDoneReason, t.ReadyForDoneVisits,
		t.DueTs, t.DueSoonLeadMinutes,
	)
	return err
}

// taskUpsertConflictClause deliberately omits `description` and `title`; do not
// add them back. Task writers are load-mutate-save with no optimistic lock, so
// every listed column is replayed as the handler read it: with description
// listed, a priority change silently undid a description edit already answered
// 200 (measured: a deterministic interleave lost it every time). Those two
// columns are written only by SetTaskDescriptionOn / SetTaskTitleOn and by the
// create INSERT. Every column still listed remains last-writer-wins.
const taskUpsertConflictClause = `
		ON CONFLICT (id) DO UPDATE SET
			type_key = excluded.type_key,
			dedupe_key = excluded.dedupe_key, inputs = excluded.inputs,
			status = excluded.status,
			lock = excluded.lock,
			priority = excluded.priority,
			executor_kind = excluded.executor_kind,
			executor_id = excluded.executor_id,
			creator_id = excluded.creator_id,
			waiting_reason = excluded.waiting_reason,
			created_ts = excluded.created_ts, updated_ts = excluded.updated_ts,
			closed_ts = excluded.closed_ts,
			duplicate_of = excluded.duplicate_of,
			reassigned_from = excluded.reassigned_from,
			reassigned_from_kind = excluded.reassigned_from_kind,
			handover_note = excluded.handover_note,
			handover_note_ts = excluded.handover_note_ts,
			handover_note_by = excluded.handover_note_by,
			outsource_runtime = excluded.outsource_runtime,
			outsource_model = excluded.outsource_model,
			outsource_effort = excluded.outsource_effort,
			outsource_machine = excluded.outsource_machine,
			outsource_dispatched = excluded.outsource_dispatched,
			frozen_by = excluded.frozen_by,
			kickoff_notified_to = excluded.kickoff_notified_to,
			forced_done_by = excluded.forced_done_by,
			forced_done_reason = excluded.forced_done_reason,
			ready_for_done_visits = excluded.ready_for_done_visits,
			due_ts = excluded.due_ts,
			due_soon_lead_minutes = excluded.due_soon_lead_minutes`

func (d *DAL) ListTaskDeps(taskID string) ([]string, error) {
	rows, err := d.rdb.Query(
		`SELECT blocked_by FROM task_dep WHERE task_id = ? ORDER BY blocked_by`,
		taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var b string
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (d *DAL) TaskDepsOf(taskIDs []string) (map[string][]string, error) {
	list, err := jsonList(taskIDs)
	if err != nil {
		return nil, err
	}
	rows, err := d.rdb.Query(
		`SELECT task_id, blocked_by FROM task_dep WHERE task_id`+sqlInJSONList+`
		 ORDER BY task_id, blocked_by`, list)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]string{}
	for rows.Next() {
		var t, b string
		if err := rows.Scan(&t, &b); err != nil {
			return nil, err
		}
		out[t] = append(out[t], b)
	}
	return out, rows.Err()
}

func (d *DAL) ListTasksBlockedBy(blockerID string) ([]Task, error) {
	rows, err := d.rdb.Query(`
		SELECT `+taskColumns+` FROM task
		WHERE id IN (SELECT task_id FROM task_dep WHERE blocked_by = ?)
		ORDER BY id`, blockerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (d *DAL) AddTaskDep(taskID, blockedBy string) error {
	_, err := d.wdb.Exec(
		`INSERT OR IGNORE INTO task_dep (task_id, blocked_by) VALUES (?, ?)`,
		taskID, blockedBy)
	return err
}

// replaceTaskDepsOn takes the caller's transaction because the delete and the
// inserts must land together: alone, a failed insert leaves the task with no
// blockers at all.
func replaceTaskDepsOn(ex sqlExecer, taskID string, blockedBy []string) error {
	if _, err := ex.Exec(`DELETE FROM task_dep WHERE task_id = ?`, taskID); err != nil {
		return err
	}
	for _, b := range blockedBy {
		if _, err := ex.Exec(
			`INSERT OR IGNORE INTO task_dep (task_id, blocked_by) VALUES (?, ?)`,
			taskID, b); err != nil {
			return err
		}
	}
	return nil
}

type TaskStep struct {
	ID            string
	TaskID        string
	OrderIdx      int
	Name          string
	DoD           string
	Status        string
	ParallelGroup string
	IsGate        bool
	ReplyCardID   string
	WaitingReason string
	Note          string
	StartedTS     float64
	FinishedTS    float64
}

const taskStepColumns = `id, task_id, order_idx, name, dod, status,
	parallel_group, is_gate, reply_card_id, waiting_reason, note, started_ts, finished_ts`

func scanTaskStep(row interface{ Scan(...any) error }) (TaskStep, error) {
	var st TaskStep
	var isGate int
	err := row.Scan(
		&st.ID, &st.TaskID, &st.OrderIdx, &st.Name, &st.DoD, &st.Status,
		&st.ParallelGroup, &isGate, &st.ReplyCardID, &st.WaitingReason, &st.Note,
		&st.StartedTS, &st.FinishedTS,
	)
	if err != nil {
		return TaskStep{}, err
	}
	st.IsGate = isGate != 0
	return st, nil
}

func (d *DAL) ListTaskSteps(taskID string) ([]TaskStep, error) {
	return listTaskStepsOn(d.rdb, taskID)
}

func listTaskStepsOn(q sqlQuerier, taskID string) ([]TaskStep, error) {
	rows, err := q.Query(`
		SELECT `+taskStepColumns+` FROM task_step
		WHERE task_id = ? ORDER BY order_idx, id`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TaskStep
	for rows.Next() {
		st, err := scanTaskStep(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, rows.Err()
}

func (d *DAL) AllTaskSteps() (map[string][]TaskStep, error) {
	rows, err := d.rdb.Query(
		`SELECT ` + taskStepColumns + ` FROM task_step ORDER BY task_id, order_idx, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]TaskStep{}
	for rows.Next() {
		st, err := scanTaskStep(rows)
		if err != nil {
			return nil, err
		}
		out[st.TaskID] = append(out[st.TaskID], st)
	}
	return out, rows.Err()
}

type TaskStepProgress struct {
	Done  int
	Total int
}

// TaskStepProgressOf is the SQL twin of domain.go TaskProgress; keep the two
// agreeing.
func (d *DAL) TaskStepProgressOf(taskIDs []string) (map[string]TaskStepProgress, error) {
	list, err := jsonList(taskIDs)
	if err != nil {
		return nil, err
	}
	rows, err := d.rdb.Query(
		`SELECT task_id,
		        SUM(CASE WHEN status != ? THEN 1 ELSE 0 END) AS total,
		        SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS done
		   FROM task_step WHERE task_id`+sqlInJSONList+` GROUP BY task_id`,
		StepStatusSuperseded, StepStatusDone, list)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]TaskStepProgress{}
	for rows.Next() {
		var taskID string
		var total, done int
		if err := rows.Scan(&taskID, &total, &done); err != nil {
			return nil, err
		}
		out[taskID] = TaskStepProgress{Done: done, Total: total}
	}
	return out, rows.Err()
}

type TaskCurrentStep struct {
	ID   string
	Name string
}

// TaskCurrentStepOf is the SQL twin of domain.go CurrentStep; keep the two
// agreeing.
func (d *DAL) TaskCurrentStepOf(taskIDs []string) (map[string]TaskCurrentStep, error) {
	list, err := jsonList(taskIDs)
	if err != nil {
		return nil, err
	}
	rows, err := d.rdb.Query(`
		SELECT task_id, id, name FROM (
		  SELECT task_id, id, name,
		         ROW_NUMBER() OVER (
		           PARTITION BY task_id ORDER BY order_idx, id) AS rn
		    FROM task_step
		   WHERE status != ? AND status != ? AND task_id`+sqlInJSONList+`
		) WHERE rn = 1`, StepStatusDone, StepStatusSuperseded, list)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]TaskCurrentStep{}
	for rows.Next() {
		var taskID string
		var cur TaskCurrentStep
		if err := rows.Scan(&taskID, &cur.ID, &cur.Name); err != nil {
			return nil, err
		}
		out[taskID] = cur
	}
	return out, rows.Err()
}

func (d *DAL) GetTaskStep(id string) (*TaskStep, error) { return getTaskStepOn(d.rdb, id) }

func getTaskStepOn(q sqlRowQuerier, id string) (*TaskStep, error) {
	row := q.QueryRow(
		`SELECT `+taskStepColumns+` FROM task_step WHERE id = ?`, id)
	st, err := scanTaskStep(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &st, nil
}

func (d *DAL) SetTaskStepNote(id, note string) (bool, error) {
	return setTaskStepNoteOn(d.wdb, id, note)
}

func setTaskStepNoteOn(ex sqlExecer, id, note string) (bool, error) {
	res, err := ex.Exec(`UPDATE task_step SET note = ? WHERE id = ?`, note, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func SetTaskDescriptionOn(ex sqlExecer, id, description string, updatedTS float64) (bool, error) {
	res, err := ex.Exec(
		`UPDATE task SET description = ?, updated_ts = ? WHERE id = ?`,
		description, updatedTS, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// taskDescriptionOn / taskTitleOn must read inside the writing transaction, not
// reuse the handler's earlier read: the retained history revision has to be the
// state this write replaced (see SaveWithDocumentHistory).
func taskDescriptionOn(q sqlRowQuerier, id string) (string, bool, error) {
	var description string
	err := q.QueryRow(`SELECT description FROM task WHERE id = ?`, id).Scan(&description)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return description, true, nil
}

func SetTaskTitleOn(ex sqlExecer, id, title string, updatedTS float64) (bool, error) {
	res, err := ex.Exec(
		`UPDATE task SET title = ?, updated_ts = ? WHERE id = ?`,
		title, updatedTS, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func taskTitleOn(q sqlRowQuerier, id string) (string, bool, error) {
	var title string
	err := q.QueryRow(`SELECT title FROM task WHERE id = ?`, id).Scan(&title)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return title, true, nil
}

// TouchTaskUpdatedTS exists because an open cockpit task card re-reads its step
// detail only when updated_ts changes (the SSE task delta carries no steps), so
// a step-only write such as a note must bump it or stay invisible.
func (d *DAL) TouchTaskUpdatedTS(id string, ts float64) error {
	return touchTaskUpdatedTSOn(d.wdb, id, ts)
}

func touchTaskUpdatedTSOn(ex sqlExecer, id string, ts float64) error {
	_, err := ex.Exec(`UPDATE task SET updated_ts = ? WHERE id = ?`, ts, id)
	return err
}

func (d *DAL) PutTaskStep(st TaskStep) error { return putTaskStepOn(d.wdb, st) }

// putTaskStepOn's conflict clause deliberately omits `note`; do not add it back.
// Other step writers load-mutate-save through here, so a listed note replays a
// stale copy over a handover note already answered 200 (measured: a
// deterministic interleave lost it every time; the concurrent repro misses about
// one run in five, so one green run proves nothing). For existing rows the note
// is written only by SetTaskStepNote, whose single-column UPDATE also cannot
// resurrect a step deleted between read and write the way this upsert can.
// Every column still listed remains last-writer-wins.
func putTaskStepOn(ex sqlExecer, st TaskStep) error {
	isGate := 0
	if st.IsGate {
		isGate = 1
	}
	_, err := ex.Exec(`
		INSERT INTO task_step (`+taskStepColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			task_id = excluded.task_id, order_idx = excluded.order_idx,
			name = excluded.name, dod = excluded.dod,
			status = excluded.status,
			parallel_group = excluded.parallel_group,
			is_gate = excluded.is_gate,
			reply_card_id = excluded.reply_card_id,
			waiting_reason = excluded.waiting_reason,
			started_ts = excluded.started_ts,
			finished_ts = excluded.finished_ts`,
		st.ID, st.TaskID, st.OrderIdx, st.Name, st.DoD, st.Status,
		st.ParallelGroup, isGate, st.ReplyCardID, st.WaitingReason, st.Note,
		st.StartedTS, st.FinishedTS,
	)
	return err
}

// replaceTaskStepsOn: which rows to retain / supersede is the handler's call (it
// joins reply_card); this never reads the card table. A frozen row keeps
// started_ts and reply_card_id so its question-and-answer history still renders.
func replaceTaskStepsOn(tx *writeTx, taskID string, retain, supersede []string,
	supersededTS float64, newSteps []TaskStep) ([]TaskStep, error) {
	existing, err := listTaskStepsOn(tx, taskID)
	if err != nil {
		return nil, err
	}
	preserved := map[string]bool{}
	for _, id := range retain {
		preserved[id] = true
	}
	superseded := map[string]bool{}
	for _, id := range supersede {
		preserved[id] = true
		superseded[id] = true
	}
	var kept []TaskStep
	for _, st := range existing {
		if !StepIsTerminal(st.Status) && !preserved[st.ID] {
			if _, err := tx.Exec(
				`DELETE FROM task_step WHERE id = ?`, st.ID); err != nil {
				return nil, err
			}
			continue
		}
		if superseded[st.ID] {
			st.Status = StepStatusSuperseded
			st.FinishedTS = supersededTS
		}
		kept = append(kept, st)
	}
	for i := range kept {
		kept[i].OrderIdx = i
		if _, err := tx.Exec(
			`UPDATE task_step SET order_idx = ?, status = ?, finished_ts = ?
			  WHERE id = ?`,
			kept[i].OrderIdx, kept[i].Status, kept[i].FinishedTS,
			kept[i].ID); err != nil {
			return nil, err
		}
	}
	out := kept
	for i, st := range newSteps {
		st.TaskID = taskID
		st.OrderIdx = len(kept) + i
		if st.Status == "" {
			st.Status = StepStatusPending
		}
		isGate := 0
		if st.IsGate {
			isGate = 1
		}
		if _, err := tx.Exec(`
			INSERT INTO task_step (`+taskStepColumns+`)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			st.ID, st.TaskID, st.OrderIdx, st.Name, st.DoD, st.Status,
			st.ParallelGroup, isGate, st.ReplyCardID, st.WaitingReason, st.Note,
			st.StartedTS, st.FinishedTS); err != nil {
			return nil, err
		}
		out = append(out, st)
	}
	return out, nil
}

// OutsourceWorker is the worker-vocabulary view of a kind='outsource' member row
// (the outsource_worker table was folded into member, migrations/00025). The
// vocabulary stays because the frozen wire DTO and the scheduler speak it;
// Status is derived, never stored.
type OutsourceWorker Member

func workerStatusFrom(rosterStatus string, activatedTS float64) string {
	if rosterStatus == RosterStatusRemoved {
		return WorkerStatusReleased
	}
	if activatedTS > 0 {
		return WorkerStatusActive
	}
	return WorkerStatusAssigned
}

func workerFromMember(m Member) OutsourceWorker {
	taskID := ""
	if m.LinkedTaskID != nil {
		taskID = *m.LinkedTaskID
	}
	w := OutsourceWorker(m)
	w.Name = ""
	w.Kind = ""
	w.RoleKey = ""
	w.RosterStatus = ""
	w.LinkedTaskID = nil
	w.HandoverNoticedTS = 0
	w.AgentIatFloor = 0
	w.TokenKeyID = ""
	w.Runtime = NormalizeRuntime(m.Runtime)
	w.TaskID = taskID
	w.Status = workerStatusFrom(m.RosterStatus, m.ActivatedTS)
	return w
}

// memberFromWorker: role_key stays "" so an outsource member gets the plain
// agent authz floor. The first write with Status active stamps activated_ts —
// the report_waking claim, the only assigned→active edge.
func memberFromWorker(w OutsourceWorker) Member {
	m := Member(w)
	identity := Member{
		Name:    w.Codename,
		Kind:    KindOutsource,
		RoleKey: "",
		Runtime: NormalizeRuntime(w.Runtime),
	}
	m.Name = identity.Name
	m.Kind = identity.Kind
	m.RoleKey = identity.RoleKey
	m.Runtime = identity.Runtime
	m.RosterStatus = RosterStatusActive
	if w.Status == WorkerStatusReleased {
		m.RosterStatus = RosterStatusRemoved
	}
	switch w.Status {
	case WorkerStatusAssigned:
		m.ActivatedTS = 0
	case WorkerStatusActive:
		if m.ActivatedTS == 0 {
			m.ActivatedTS = nowSecs()
		}
	}
	taskID := w.TaskID
	m.LinkedTaskID = &taskID
	m.TaskID = ""
	m.Status = ""
	return m
}

// ListOutsourceWorkers includes released workers: the outsource tick still has
// their sessions to reclaim.
func (d *DAL) ListOutsourceWorkers() ([]OutsourceWorker, error) {
	rows, err := d.rdb.Query(`SELECT ` + memberColumns +
		` FROM member WHERE kind = 'outsource' ORDER BY created_ts, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OutsourceWorker
	for rows.Next() {
		m, err := scanMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, workerFromMember(m))
	}
	return out, rows.Err()
}

func (d *DAL) GetOutsourceWorker(id string) (*OutsourceWorker, error) {
	return getOutsourceWorkerOn(d.rdb, id)
}

func getOutsourceWorkerOn(q sqlRowQuerier, id string) (*OutsourceWorker, error) {
	row := q.QueryRow(`SELECT `+memberColumns+
		` FROM member WHERE id = ? AND kind = 'outsource'`, id)
	m, err := scanMember(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	w := workerFromMember(m)
	return &w, nil
}

// countWorkersOfTaskOn counts every worker the task ever had, released ones
// included: linked_task_id stays on the row after release.
func countWorkersOfTaskOn(q sqlRowQuerier, taskID string) (int, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM member
		WHERE kind = 'outsource' AND linked_task_id = ?`, taskID).Scan(&n)
	return n, err
}

// The releases read the rows they flip inside the transaction that flips them,
// so a worker released by someone else in between is neither released again
// nor reported as released here.
func (d *DAL) ReleaseWorkersForTask(taskID string, now float64) (flipped []OutsourceWorker, err error) {
	err = d.inTx(func(tx *writeTx) error {
		flipped = nil
		rows, err := tx.Query(`SELECT `+memberColumns+` FROM member
			WHERE kind = 'outsource' AND linked_task_id = ? AND roster_status != ?
			ORDER BY created_ts, id`, taskID, RosterStatusRemoved)
		if err != nil {
			return err
		}
		for rows.Next() {
			m, err := scanMember(rows)
			if err != nil {
				rows.Close()
				return err
			}
			flipped = append(flipped, workerFromMember(m))
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		for i := range flipped {
			flipped[i].Status = WorkerStatusReleased
			flipped[i].ReleasedTS = now
			if err := releaseWorkerOn(tx, flipped[i].ID, now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return flipped, nil
}

// ReleaseWorkerByID releases by worker id, not task: the deferred handover
// dismiss must fire only the predecessor, and after an outsource→outsource
// takeover the successor is already bound to the same task_id.
func (d *DAL) ReleaseWorkerByID(workerID string, now float64) (released *OutsourceWorker, err error) {
	err = d.inTx(func(tx *writeTx) error {
		released = nil
		w, err := getOutsourceWorkerOn(tx, workerID)
		if err != nil || w == nil || w.Status == WorkerStatusReleased {
			return err
		}
		w.Status = WorkerStatusReleased
		w.ReleasedTS = now
		if err := releaseWorkerOn(tx, workerID, now); err != nil {
			return err
		}
		released = w
		return nil
	})
	if err != nil {
		return nil, err
	}
	return released, nil
}

func releaseWorkerOn(ex sqlExecer, workerID string, now float64) error {
	_, err := ex.Exec(`
		UPDATE member SET roster_status = ?, released_ts = ?
		WHERE id = ? AND kind = 'outsource'`,
		RosterStatusRemoved, now, workerID)
	if err != nil {
		return err
	}
	if err := deleteChatGroupMemberOn(ex, workerID); err != nil {
		return err
	}
	return deleteChatSuggestedRepliesOn(ex, workerID)
}

// IsSeed and IsDefault are not columns: FoldTaskManual sets them. A row read
// straight from the DAL is an overlay and says nothing about the seed.
type TaskManual struct {
	TypeKey     string
	DisplayName string
	Purpose     string
	Fields      string
	SopMD       string
	Assignee    string // JSON object; "{}" = unset
	UpdatedTS   float64
	Tombstoned  bool
	IsSeed      bool
	IsDefault   bool
}

const taskManualColumns = `type_key, purpose, fields, sop_md,
	assignee, updated_ts, display_name, tombstoned`

func scanTaskManual(row interface{ Scan(...any) error }) (TaskManual, error) {
	var m TaskManual
	err := row.Scan(
		&m.TypeKey, &m.Purpose, &m.Fields, &m.SopMD,
		&m.Assignee, &m.UpdatedTS, &m.DisplayName, &m.Tombstoned,
	)
	return m, err
}

func (d *DAL) ListTaskManuals() ([]TaskManual, error) {
	rows, err := d.rdb.Query(
		`SELECT ` + taskManualColumns + ` FROM task_manual
		ORDER BY (CASE WHEN display_name = '' THEN type_key ELSE display_name END)
		COLLATE NOCASE, type_key`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TaskManual
	for rows.Next() {
		m, err := scanTaskManual(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (d *DAL) GetTaskManual(typeKey string) (*TaskManual, error) {
	return getTaskManualOn(d.rdb, typeKey)
}

func getTaskManualOn(q sqlRowQuerier, typeKey string) (*TaskManual, error) {
	row := q.QueryRow(
		`SELECT `+taskManualColumns+` FROM task_manual WHERE type_key = ?`, typeKey)
	m, err := scanTaskManual(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (d *DAL) PutTaskManual(m TaskManual) error {
	return putTaskManualOn(d.wdb, m)
}

func putTaskManualOn(ex sqlExecer, m TaskManual) error {
	_, err := ex.Exec(`
		INSERT INTO task_manual (`+taskManualColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (type_key) DO UPDATE SET
			purpose = excluded.purpose, fields = excluded.fields,
			sop_md = excluded.sop_md,
			assignee = excluded.assignee, updated_ts = excluded.updated_ts,
			display_name = excluded.display_name,
			tombstoned = excluded.tombstoned`,
		m.TypeKey, m.Purpose, m.Fields, m.SopMD,
		m.Assignee, m.UpdatedTS, m.DisplayName, m.Tombstoned,
	)
	return err
}

func (d *DAL) DeleteTaskManual(typeKey string) (deleted, repliesDeleted bool, err error) {
	err = d.inTx(func(tx *writeTx) error {
		res, err := tx.Exec(`DELETE FROM task_manual WHERE type_key = ?`, typeKey)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		deleted = n > 0
		// Only the SOP stream: migration 00045 removed the retired four-field
		// bundle's history rows, and nothing can write them any more.
		if _, err = tx.Exec(`DELETE FROM document_history
			WHERE document_key = ? AND document_kind = ?`,
			typeKey, docKindTaskManualSop); err != nil {
			return err
		}
		replies, err := deleteTaskManualSuggestedRepliesOn(tx, typeKey)
		repliesDeleted = replies > 0
		return err
	})
	if err != nil {
		return false, false, err
	}
	return deleted, repliesDeleted, nil
}
