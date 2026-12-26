package main

import (
	"fmt"
	"io"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestOutsourceAwaitingAssignment(t *testing.T) {
	base := Task{
		ExecutorKind: TaskExecutorOutsource,
		Priority:     TaskPriorityMid,
		Status:       TaskStatusNotStarted,
	}
	cases := []struct {
		name string
		task Task
		want bool
	}{
		{name: "a fresh unassigned outsource task is queued", task: base, want: true},
		{name: "a reassigning outsource task is queued even when its derived status is in progress", task: func() Task {
			task := base
			task.Status = TaskStatusInProgress
			task.Lock = TaskLockReassigning
			return task
		}(), want: true},
		{name: "an in-progress task without the reassigning lock is not queued", task: func() Task {
			task := base
			task.Status = TaskStatusInProgress
			return task
		}(), want: false},
		{name: "a task already bound to a worker is not queued", task: func() Task {
			task := base
			task.ExecutorID = "ow-existing"
			return task
		}(), want: false},
		{name: "a staff task is not queued", task: func() Task {
			task := base
			task.ExecutorKind = TaskExecutorStaff
			return task
		}(), want: false},
		{name: "a frozen outsource task is never queued", task: func() Task {
			task := base
			task.Priority = TaskPriorityFrozen
			return task
		}(), want: false},
		{name: "a frozen reassigning task stays out of the queue", task: func() Task {
			task := base
			task.Priority = TaskPriorityFrozen
			task.Status = TaskStatusInProgress
			task.Lock = TaskLockReassigning
			return task
		}(), want: false},
		{name: "a reassigning task in its close-out window is still queued", task: func() Task {
			task := base
			task.Status = TaskStatusReadyForDone
			task.Lock = TaskLockReassigning
			return task
		}(), want: true},
	}
	for _, closed := range []string{TaskStatusDone, TaskStatusTerminated, TaskStatusDuplicated} {
		task := base
		task.Status = closed
		task.Lock = TaskLockReassigning
		cases = append(cases, struct {
			name string
			task Task
			want bool
		}{name: "a " + closed + " task still carrying a reassigning lock is not queued", task: task, want: false})
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := outsourceAwaitingAssignment(tc.task); got != tc.want {
				t.Fatalf("outsourceAwaitingAssignment(%+v) = %v, want %v", tc.task, got, tc.want)
			}
		})
	}
}

func TestTaskPriorityRank(t *testing.T) {
	cases := []struct {
		priority string
		want     int
	}{
		{priority: TaskPriorityHigh, want: 0},
		{priority: TaskPriorityMid, want: 1},
		{priority: TaskPriorityLow, want: 2},
		{priority: TaskPriorityFrozen, want: 3},
		{priority: "unrecognised", want: 3},
	}

	for _, tc := range cases {
		t.Run(tc.priority, func(t *testing.T) {
			if got := taskPriorityRank(tc.priority); got != tc.want {
				t.Fatalf("taskPriorityRank(%q) = %d, want %d", tc.priority, got, tc.want)
			}
		})
	}
}

func TestSortOutsourceQueue(t *testing.T) {
	candidate := func(id, priority string, createdTS float64) outsourceCandidate {
		return outsourceCandidate{TaskID: id, Priority: priority, CreatedTS: createdTS}
	}
	cases := []struct {
		name  string
		cands []outsourceCandidate
		want  []string
	}{
		{
			name: "priority is applied before creation time",
			cands: []outsourceCandidate{
				candidate("low-first", TaskPriorityLow, 1),
				candidate("high-late", TaskPriorityHigh, 30),
				candidate("mid-first", TaskPriorityMid, 0),
				candidate("high-first", TaskPriorityHigh, 10),
			},
			want: []string{"high-first", "high-late", "mid-first", "low-first"},
		},
		{
			name: "the task id breaks equal-priority and equal-time ties",
			cands: []outsourceCandidate{
				candidate("T-20", TaskPriorityMid, 12),
				candidate("T-2", TaskPriorityMid, 12),
				candidate("T-1", TaskPriorityMid, 12),
			},
			want: []string{"T-1", "T-2", "T-20"},
		},
		{
			name: "frozen and unknown priorities share the final rank and use the task id tie-break",
			cands: []outsourceCandidate{
				candidate("unknown-late", "unknown", 20),
				candidate("frozen-first", TaskPriorityFrozen, 1),
				candidate("unknown-first", "unknown", 1),
			},
			want: []string{"frozen-first", "unknown-first", "unknown-late"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := sortOutsourceQueue(tc.cands)
			ids := make([]string, len(got))
			for i := range got {
				ids[i] = got[i].TaskID
			}
			if !reflect.DeepEqual(ids, tc.want) {
				t.Fatalf("sorted task ids = %v, want %v", ids, tc.want)
			}
		})
	}
}

func TestOutsourceDecide(t *testing.T) {
	candidate := func(id, typeKey, priority string, createdTS float64) outsourceCandidate {
		return outsourceCandidate{
			TaskID: id, TypeKey: typeKey, Priority: priority, CreatedTS: createdTS,
		}
	}
	assignment := func(id, typeKey, runtime, model, effort, machine string, fromTarget bool) outsourceAssignment {
		return outsourceAssignment{
			TaskID: id, TypeKey: typeKey, Runtime: runtime, Model: model,
			Effort: effort, Machine: machine, ExplicitTarget: fromTarget,
		}
	}

	t.Run("a zero global cap pauses every assignment", func(t *testing.T) {
		got := outsourceDecide(
			[]outsourceCandidate{candidate("T-1", "tm-a", TaskPriorityHigh, 1)},
			map[string]outsourceTypeSpec{"tm-a": {Copies: 0, Runtime: RuntimeClaude}},
			map[string]int{}, 0, 0,
		)
		if got != nil {
			t.Fatalf("zero-cap decisions = %+v, want nil", got)
		}
	})

	t.Run("a negative global cap is unlimited and each admission advances the per-type count", func(t *testing.T) {
		cands := []outsourceCandidate{
			candidate("low-a", "tm-a", TaskPriorityLow, 30),
			candidate("high-a", "tm-a", TaskPriorityHigh, 10),
			candidate("mid-b", "tm-b", TaskPriorityMid, 20),
			candidate("high-a", "tm-a", TaskPriorityHigh, 11),
			candidate("frozen", "tm-a", TaskPriorityFrozen, 1),
			candidate("no-manual", "tm-missing", TaskPriorityHigh, 1),
		}
		liveByType := map[string]int{"tm-a": 0, "tm-b": 0}
		before := map[string]int{"tm-a": 0, "tm-b": 0}
		got := outsourceDecide(cands, map[string]outsourceTypeSpec{
			"tm-a": {Copies: 2, Runtime: RuntimeClaude, Model: "sonnet", Effort: "high", Machine: "m-a"},
			"tm-b": {Copies: 1, Runtime: RuntimeCodex, Model: "gpt-5", Effort: "medium", Machine: "m-b"},
		}, liveByType, 0, -1)
		want := []outsourceAssignment{
			assignment("high-a", "tm-a", RuntimeClaude, "sonnet", "high", "m-a", false),
			assignment("mid-b", "tm-b", RuntimeCodex, "gpt-5", "medium", "m-b", false),
			assignment("low-a", "tm-a", RuntimeClaude, "sonnet", "high", "m-a", false),
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decisions = %+v, want %+v", got, want)
		}
		if !reflect.DeepEqual(liveByType, before) {
			t.Fatalf("liveByType was mutated to %+v, want %+v", liveByType, before)
		}
	})

	t.Run("the global cap is folded after each admitted task", func(t *testing.T) {
		cands := []outsourceCandidate{
			candidate("high", "tm-a", TaskPriorityHigh, 1),
			candidate("mid", "tm-b", TaskPriorityMid, 2),
			candidate("low", "tm-c", TaskPriorityLow, 3),
		}
		specs := map[string]outsourceTypeSpec{
			"tm-a": {Runtime: RuntimeClaude},
			"tm-b": {Runtime: RuntimeClaude},
			"tm-c": {Runtime: RuntimeClaude},
		}
		got := outsourceDecide(cands, specs, map[string]int{}, 1, 3)
		want := []outsourceAssignment{
			assignment("high", "tm-a", RuntimeClaude, "", "medium", "", false),
			assignment("mid", "tm-b", RuntimeClaude, "", "medium", "", false),
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decisions = %+v, want %+v", got, want)
		}
	})

	t.Run("a full type cap skips that type while another type can still fit", func(t *testing.T) {
		cands := []outsourceCandidate{
			candidate("same-type", "tm-a", TaskPriorityHigh, 1),
			candidate("other-type", "tm-b", TaskPriorityMid, 2),
		}
		got := outsourceDecide(cands, map[string]outsourceTypeSpec{
			"tm-a": {Copies: 1, Runtime: RuntimeClaude},
			"tm-b": {Copies: 1, Runtime: RuntimeCodex},
		}, map[string]int{"tm-a": 1}, 1, -1)
		want := []outsourceAssignment{
			assignment("other-type", "tm-b", RuntimeCodex, "", "medium", "", false),
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decisions = %+v, want %+v", got, want)
		}
	})

	t.Run("an explicit target supplies its own worker fields but still inherits the type copies cap", func(t *testing.T) {
		c := candidate("target", "tm-a", TaskPriorityHigh, 1)
		c.TargetRuntime = " codex "
		c.TargetModel = "gpt-5"
		c.TargetEffort = "xhigh"
		c.TargetMachine = "m-target"
		c.Dispatched = true
		got := outsourceDecide([]outsourceCandidate{c}, map[string]outsourceTypeSpec{
			"tm-a": {Copies: 1, Runtime: RuntimeClaude, Model: "sonnet", Effort: "low", Machine: "m-manual"},
		}, map[string]int{}, 0, -1)
		want := []outsourceAssignment{
			assignment("target", "tm-a", RuntimeCodex, "gpt-5", "xhigh", "m-target", true),
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("decisions = %+v, want %+v", got, want)
		}

		c.TypeKey = ""
		got = outsourceDecide([]outsourceCandidate{c}, map[string]outsourceTypeSpec{}, map[string]int{}, 0, 1)
		want = []outsourceAssignment{
			assignment("target", "", RuntimeCodex, "gpt-5", "xhigh", "m-target", true),
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("typeless target decisions = %+v, want %+v", got, want)
		}
	})
}

func TestFillTypeSpecFromSnapshot(t *testing.T) {
	candidate := func(runtime, model, effort, machine string) outsourceCandidate {
		return outsourceCandidate{
			TargetRuntime: runtime, TargetModel: model,
			TargetEffort: effort, TargetMachine: machine,
		}
	}
	cases := []struct {
		name string
		spec outsourceTypeSpec
		c    outsourceCandidate
		want outsourceTypeSpec
	}{
		{
			name: "blank manual fields inherit the matching snapshot and preserve copies",
			spec: outsourceTypeSpec{Copies: 2, Runtime: RuntimeClaude},
			c:    candidate(RuntimeClaude, "sonnet", "high", "m-box"),
			want: outsourceTypeSpec{Copies: 2, Runtime: RuntimeClaude, Model: "sonnet", Effort: "high", Machine: "m-box"},
		},
		{
			name: "an empty manual runtime takes the snapshot runtime and model together",
			spec: outsourceTypeSpec{Copies: 0},
			c:    candidate(RuntimeCodex, "gpt-5", "xhigh", "m-codex"),
			want: outsourceTypeSpec{Copies: 0, Runtime: RuntimeCodex, Model: "gpt-5", Effort: "xhigh", Machine: "m-codex"},
		},
		{
			name: "a snapshot from another runtime cannot supply its model",
			spec: outsourceTypeSpec{Copies: 1, Runtime: RuntimeClaude},
			c:    candidate(RuntimeCodex, "gpt-5", "high", "m-codex"),
			want: outsourceTypeSpec{Copies: 1, Runtime: RuntimeClaude, Effort: "high", Machine: "m-codex"},
		},
		{
			name: "manual decisions win and the only defaults are runtime and effort",
			spec: outsourceTypeSpec{Copies: 3, Model: "opus", Machine: "m-manual"},
			c:    candidate("", "sonnet", "", "m-snapshot"),
			want: outsourceTypeSpec{Copies: 3, Runtime: RuntimeClaude, Model: "opus", Effort: "medium", Machine: "m-manual"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := fillTypeSpecFromSnapshot(tc.spec, tc.c); got != tc.want {
				t.Fatalf("resolved spec = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestOutsourceSpecOf(t *testing.T) {
	cases := []struct {
		name     string
		assignee string
		want     *outsourceTypeSpec
	}{
		{name: "an empty assignee is unset", assignee: "", want: nil},
		{name: "an empty object is unset", assignee: "{}", want: nil},
		{name: "a staff assignee is not an outsource spec", assignee: `{"kind":"staff","id":"kip"}`, want: nil},
		{name: "invalid JSON is ignored", assignee: `{"kind":"outsource"`, want: nil},
		{
			name:     "omitted fields use the manual defaults",
			assignee: `{"kind":"outsource"}`,
			want:     &outsourceTypeSpec{Copies: 1, Runtime: RuntimeClaude, Effort: "medium"},
		},
		{
			name:     "provided fields are trimmed and copies zero means unlimited",
			assignee: `{"kind":"outsource","runtime":" codex ","model":" gpt-5 ","effort":" high ","copies":0,"machine":" m-box "}`,
			want:     &outsourceTypeSpec{Copies: 0, Runtime: RuntimeCodex, Model: "gpt-5", Effort: "high", Machine: "m-box"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := outsourceSpecOf(TaskManual{Assignee: tc.assignee})
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("outsourceSpecOf(%q) = %+v, want %+v", tc.assignee, got, tc.want)
			}
		})
	}
}

func TestOutsourceLog(t *testing.T) {
	readPipe, writePipe, err := os.Pipe()
	if err != nil {
		t.Fatalf("os.Pipe: %v", err)
	}
	previous := os.Stderr
	os.Stderr = writePipe
	t.Cleanup(func() {
		os.Stderr = previous
		readPipe.Close()
		writePipe.Close()
	})

	outsourceLog("assigned %s (%d)", "T-1", 2)
	if err := writePipe.Close(); err != nil {
		t.Fatalf("close stderr pipe: %v", err)
	}
	got, err := io.ReadAll(readPipe)
	if err != nil {
		t.Fatalf("read captured log: %v", err)
	}
	if string(got) != "[outsource] assigned T-1 (2)\n" {
		t.Fatalf("captured log = %q", got)
	}
}

func outsourceSchedTestQueuedTask(t *testing.T, d *DAL, id, typeKey string) Task {
	t.Helper()
	return dalPutTask(t, d, Task{
		ID:           id,
		TypeKey:      typeKey,
		Title:        "Queued outsource work",
		Inputs:       map[string]any{},
		Status:       TaskStatusNotStarted,
		Priority:     TaskPriorityHigh,
		ExecutorKind: TaskExecutorOutsource,
		CreatorID:    wireOwnerID,
		CreatedTS:    1700000000,
		UpdatedTS:    1700000000,
	})
}

func outsourceSchedTestStaffedTasks(t *testing.T, d *DAL) map[string]bool {
	t.Helper()
	workers, err := d.ListOutsourceWorkers()
	if err != nil {
		t.Fatalf("ListOutsourceWorkers: %v", err)
	}
	staffed := map[string]bool{}
	for _, w := range workers {
		staffed[w.TaskID] = true
	}
	return staffed
}

func TestRunOutsourceTick(t *testing.T) {
	t.Run("a stopped worker is sent a STOP at its 加速停止 deadline whether or not it has reported waking, and is not collected while its session is connected", func(t *testing.T) {
		for _, status := range []string{WorkerStatusActive, WorkerStatusAssigned} {
			t.Run(status, func(t *testing.T) {
				api, h, d, owner := newAPITestServer(t)
				apiTestWorkerFixture(t, h, d, owner, "ow-abc123", status)
				if err := d.SetMemberDesiredMachineID("ow-abc123", ServerSelfHost); err != nil {
					t.Fatalf("SetMemberDesiredMachineID: %v", err)
				}
				apiTestListen(t, api, ServerSelfHost)
				if _, err := api.hub.Connect("ow-abc123", ServerSelfHost); err != nil {
					t.Fatalf("hub.Connect: %v", err)
				}
				if code, data := apiJSON(t, h, "POST", "/api/members/ow-abc123/deactivate", owner, ""); code != 200 {
					t.Fatalf("stop: %d %v", code, data)
				}
				if code, data := apiJSON(t, h, "POST", "/api/members/ow-abc123/accelerated-stop", owner, ""); code != 200 {
					t.Fatalf("accelerated-stop: %d %v", code, data)
				}
				anchor := apiTestMemberRow(t, d, "ow-abc123").StoppingSince

				api.runOutsourceTick(anchor + 119)
				early := wsVerbs(t, api, ServerSelfHost)
				earlyRow := apiTestMemberRow(t, d, "ow-abc123")
				dashboard := apiTestListen(t, api, "")
				api.runOutsourceTick(anchor + 120)

				apiWantValue(t, "one second short of the deadline", any(early), any([]any{}))
				if earlyRow.StoppedSince != 0 {
					t.Fatalf("stopped_since=%v one second short of the deadline, want 0", earlyRow.StoppedSince)
				}
				apiWantValue(t, "at the deadline", any(wsVerbs(t, api, ServerSelfHost)), any([]any{"stop"}))
				if got := apiTestMemberRow(t, d, "ow-abc123").StoppedSince; got != 0 {
					t.Fatalf("stopped_since=%v at the deadline, want 0: collection waits for the session to be confirmed gone", got)
				}
				apiTestWantWorker(t, h, owner, "ow-abc123", apiTestWorkerRow(t, map[string]any{
					"status": status, "presence": "stopping", "desired_state": "offline",
					"desired_machine_id": ServerSelfHost, "machine": ServerSelfHost,
					"refocus_op": "accelerated_stop", "refocus_deadline": anchor + 120,
				}))
				dashboard.wantFrames()
			})
		}
	})

	t.Run("a stopped worker whose session is confirmed gone is collected whether or not it has reported waking", func(t *testing.T) {
		for _, status := range []string{WorkerStatusActive, WorkerStatusAssigned} {
			t.Run(status, func(t *testing.T) {
				api, h, d, owner := newAPITestServer(t)
				apiTestWorkerFixture(t, h, d, owner, "ow-abc123", status)
				if err := d.SetMemberDesiredMachineID("ow-abc123", ServerSelfHost); err != nil {
					t.Fatalf("SetMemberDesiredMachineID: %v", err)
				}
				apiTestListen(t, api, ServerSelfHost)
				session, err := api.hub.Connect("ow-abc123", ServerSelfHost)
				if err != nil {
					t.Fatalf("hub.Connect: %v", err)
				}
				if code, data := apiJSON(t, h, "POST", "/api/members/ow-abc123/deactivate", owner, ""); code != 200 {
					t.Fatalf("stop: %d %v", code, data)
				}
				api.hub.Disconnect(session)

				api.runOutsourceTick(1000)
				api.runOutsourceTick(1119)
				early := wsVerbs(t, api, ServerSelfHost)
				dashboard := apiTestListen(t, api, "")
				api.runOutsourceTick(1120)

				apiWantValue(t, "inside the confirmation window", any(early), any([]any{}))
				apiWantValue(t, "at the window", any(wsVerbs(t, api, ServerSelfHost)), any([]any{"stop"}))
				if got := apiTestMemberRow(t, d, "ow-abc123").StoppedSince; got <= 0 {
					t.Fatalf("stopped_since=%v at the window, want the collection latched", got)
				}
				apiTestWantWorker(t, h, owner, "ow-abc123", apiTestWorkerRow(t, map[string]any{
					"status": status, "presence": "stopped", "desired_state": "offline",
					"desired_machine_id": ServerSelfHost, "machine": "",
				}))
				dashboard.wantFrames(apiTestHandoverDelta(3, "offline", apiAnyString, "server"))
			})
		}
	})

	t.Run("a queued outsource task gets a freshly minted worker", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		manual := TaskManual{
			TypeKey:     "tm-scheduler",
			DisplayName: "Scheduler manual",
			Fields:      "[]",
			Assignee:    `{"kind":"outsource","runtime":"codex","model":"gpt-5","effort":"high"}`,
		}
		dalPutManual(t, d, manual)
		task := outsourceSchedTestQueuedTask(t, d, "T-scheduler", manual.TypeKey)

		api.runOutsourceTick(1700000100)

		gotTask, err := d.GetTask(task.ID)
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		if gotTask == nil {
			t.Fatal("GetTask: no task")
		}
		if !strings.HasPrefix(gotTask.ExecutorID, "ow-") {
			t.Fatalf("task executor_id = %q, want a minted outsource worker", gotTask.ExecutorID)
		}
		workers, err := d.ListOutsourceWorkers()
		if err != nil {
			t.Fatalf("ListOutsourceWorkers: %v", err)
		}
		if len(workers) != 1 {
			t.Fatalf("worker count = %d, want 1", len(workers))
		}
		worker := workers[0]
		if worker.ID != gotTask.ExecutorID || worker.TaskID != task.ID {
			t.Fatalf("worker binding = (%q, %q), want (%q, %q)", worker.ID, worker.TaskID, gotTask.ExecutorID, task.ID)
		}
		if worker.Runtime != RuntimeCodex || worker.Model != "gpt-5" || worker.Effort != "high" {
			t.Fatalf("worker launch spec = (%q, %q, %q), want (%q, %q, %q)", worker.Runtime, worker.Model, worker.Effort, RuntimeCodex, "gpt-5", "high")
		}
		if worker.Status != WorkerStatusAssigned || worker.DesiredState != DesiredStateOnline {
			t.Fatalf("worker lifecycle = (%q, %q), want (%q, %q)", worker.Status, worker.DesiredState, WorkerStatusAssigned, DesiredStateOnline)
		}
		if worker.LastOp != reconcileCmdStart || !strings.HasPrefix(worker.LastOpReason, "no_machine_selected:") {
			t.Fatalf("worker placement result = (%q, %q), want a no-machine fail-closed start stamp", worker.LastOp, worker.LastOpReason)
		}
	})

	t.Run("a minted worker is named by its task id, numbered by the workers the task already had, still working or released", func(t *testing.T) {
		for _, c := range []struct {
			name    string
			taskID  string
			earlier []string
			working bool
			want    string
		}{
			{"first worker", "T-1002", nil, false, "T-1002"},
			{"old-format task id", "t-bcd87ef68a3e", nil, false, "t-bcd87ef68a3e"},
			{"after a released worker", "T-1002", []string{"T-1002"}, false, "T-1002-2"},
			{"while the earlier worker is still on it", "T-1002", []string{"T-1002"}, true, "T-1002-2"},
			{"after a released worker with an O- name", "T-1002", []string{"O-691"}, false, "T-1002-2"},
			{"after two released workers", "T-1002", []string{"O-691", "T-1002-2"}, false, "T-1002-3"},
		} {
			t.Run(c.name, func(t *testing.T) {
				api, _, d, _ := newAPITestServer(t)
				dalPutManual(t, d, TaskManual{TypeKey: "tm-scheduler", DisplayName: "Scheduler manual", Fields: "[]",
					Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet","effort":"medium","copies":0}`})
				dalWorkerOnTask(t, d, "ow-other", "O-700", "T-other", 90)
				for i, codename := range c.earlier {
					dalWorkerOnTask(t, d, fmt.Sprintf("ow-earlier-%d", i), codename, c.taskID, float64(100+i))
				}
				if !c.working {
					if _, err := d.ReleaseWorkersForTask(c.taskID, 200); err != nil {
						t.Fatalf("ReleaseWorkersForTask: %v", err)
					}
				}
				outsourceSchedTestQueuedTask(t, d, c.taskID, "tm-scheduler")

				api.runOutsourceTick(1700000100)

				got, err := d.GetTask(c.taskID)
				if err != nil || got == nil {
					t.Fatalf("GetTask: %+v (%v)", got, err)
				}
				worker, err := d.GetMember(got.ExecutorID)
				if err != nil || worker == nil {
					t.Fatalf("GetMember(%q): %+v (%v)", got.ExecutorID, worker, err)
				}
				if worker.Name != c.want || worker.Codename != c.want {
					t.Fatalf("worker (name, codename) = (%q, %q), want %q for both", worker.Name, worker.Codename, c.want)
				}
			})
		}
	})

	t.Run("a worker minted for a task whose type a group's rule names joins the end of that group and the owner is told once; a worker of another type stays ungrouped", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		for _, key := range []string{"tm-grouped", "tm-loose"} {
			dalPutManual(t, d, TaskManual{TypeKey: key, DisplayName: key, Fields: "[]",
				Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet","effort":"medium"}`})
		}
		dalWorkerOnTask(t, d, "ow-old", "O-1", "T-old", 100)
		dalPutTask(t, d, Task{ID: "T-old", TypeKey: "tm-old", Title: "Earlier work", Inputs: map[string]any{},
			Status: TaskStatusInProgress, Priority: TaskPriorityMid, ExecutorKind: TaskExecutorOutsource,
			ExecutorID: "ow-old", CreatorID: wireOwnerID, CreatedTS: 100, UpdatedTS: 100})
		chatGroupSeed(t, d, chatGroupWrite("cg-ops", "outsource", "Ops", []string{"ow-old"}, []string{"tm-grouped"}))
		grouped := outsourceSchedTestQueuedTask(t, d, "T-grouped", "tm-grouped")
		loose := outsourceSchedTestQueuedTask(t, d, "T-loose", "tm-loose")
		dashboard := apiTestListen(t, api, "")

		api.runOutsourceTick(1700000100)

		executor := func(id string) string {
			got, err := d.GetTask(id)
			if err != nil || got == nil || !strings.HasPrefix(got.ExecutorID, "ow-") {
				t.Fatalf("GetTask(%s): want a minted worker, got %+v (%v)", id, got, err)
			}
			return got.ExecutorID
		}
		joined, ungrouped := executor(grouped.ID), executor(loose.ID)
		chatGroupWantMemberRows(t, d, "ow-old", joined)
		if ungrouped == joined {
			t.Fatalf("want two workers, got one %q", joined)
		}
		var groupFrames []any
		for raw := dashboard.l.pop(); raw != nil; raw = dashboard.l.pop() {
			if frame := apiDecodeSSEFrame(t, raw); frame["topic"] == "chat_group" {
				groupFrames = append(groupFrames, frame)
			}
		}
		apiWantValue(t, "chat_group frames", any(groupFrames), any([]any{map[string]any{
			"seq":   apiAnyNumber,
			"topic": "chat_group",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "chat_group",
				"key":     "owner",
				"epoch":   apiAnyNumber,
				"deleted": false,
				"payload": nil,
			},
			"ts":      apiAnyNumber,
			"trigger": "server",
		}}))
	})

	t.Run("a worker minted for a task whose type no group's rule names joins no group and fans no chat_group frame", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		dalPutManual(t, d, TaskManual{TypeKey: "tm-loose", DisplayName: "tm-loose", Fields: "[]",
			Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet","effort":"medium"}`})
		dalPutManual(t, d, TaskManual{TypeKey: "tm-other", DisplayName: "tm-other", Fields: "[]", Assignee: "{}"})
		chatGroupSeed(t, d, chatGroupWrite("cg-ops", "outsource", "Ops", nil, []string{"tm-other"}))
		task := outsourceSchedTestQueuedTask(t, d, "T-loose", "tm-loose")
		dashboard := apiTestListen(t, api, "")

		api.runOutsourceTick(1700000100)

		if got, err := d.GetTask(task.ID); err != nil || got == nil || !strings.HasPrefix(got.ExecutorID, "ow-") {
			t.Fatalf("GetTask: want a minted worker, got %+v (%v)", got, err)
		}
		chatGroupWantMemberRows(t, d)
		for raw := dashboard.l.pop(); raw != nil; raw = dashboard.l.pop() {
			if frame := apiDecodeSSEFrame(t, raw); frame["topic"] == "chat_group" {
				t.Fatalf("want no chat_group frame, got %v", frame)
			}
		}
	})

	t.Run("a queued task of an unedited built-in type gets a worker launched as that manual ships", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		apiTestShipBuiltinAssignee(t, "builtin-role-design", map[string]any{
			"kind": "outsource", "runtime": "codex", "model": "gpt-5", "effort": "high",
		})
		task := outsourceSchedTestQueuedTask(t, d, "T-builtin", "builtin-role-design")

		api.runOutsourceTick(1700000100)

		workers, err := d.ListOutsourceWorkers()
		if err != nil {
			t.Fatalf("ListOutsourceWorkers: %v", err)
		}
		if len(workers) != 1 || workers[0].TaskID != task.ID {
			t.Fatalf("workers = %+v, want one bound to %s", workers, task.ID)
		}
		if w := workers[0]; w.Runtime != RuntimeCodex || w.Model != "gpt-5" || w.Effort != "high" {
			t.Fatalf("worker launch spec = (%q, %q, %q), want (%q, %q, %q)", w.Runtime, w.Model, w.Effort, RuntimeCodex, "gpt-5", "high")
		}
	})

	t.Run("a task terminated while it waits for its outsource successor gets no worker", func(t *testing.T) {
		for _, terminate := range []bool{false, true} {
			name := "left open, the successor is minted"
			if terminate {
				name = "terminated, nothing is minted and the hold is gone"
			}
			t.Run(name, func(t *testing.T) {
				api, h, d, owner := newAPITestServer(t)
				if code, data := apiJSON(t, h, "POST", "/api/tasks", owner,
					`{"title":"Ship it","executor_member_id":"kip"}`); code != 200 {
					t.Fatalf("create task: %d %v", code, data)
				}
				api.noOutsource = true
				if code, data := apiJSON(t, h, "POST", "/api/tasks/T-1/reassign", owner,
					`{"target":{"kind":"outsource","model":"sonnet","effort":"medium"}}`); code != 200 {
					t.Fatalf("reassign: %d %v", code, data)
				}
				if terminate {
					if code, data := apiJSON(t, h, "POST", "/api/tasks/T-1/mark-terminated", owner, ""); code != 200 {
						t.Fatalf("terminate: %d %v", code, data)
					}
				}

				api.runOutsourceTick(nowSecs())

				workers, err := d.ListOutsourceWorkers()
				if err != nil {
					t.Fatalf("ListOutsourceWorkers: %v", err)
				}
				_, task := apiJSON(t, h, "GET", "/api/tasks/T-1", owner, "")
				if !terminate {
					if len(workers) != 1 || workers[0].TaskID != "T-1" || workers[0].Status != WorkerStatusAssigned {
						t.Fatalf("workers = %+v, want one assigned successor on T-1", workers)
					}
					apiWantValue(t, "lock", task["lock"], any("reassigning"))
					return
				}
				if len(workers) != 0 {
					t.Fatalf("workers = %+v, want none for a terminated task", workers)
				}
				apiWantValue(t, "status", task["status"], any("terminated"))
				apiWantValue(t, "lock", task["lock"], any(""))
				apiWantValue(t, "executor_id", task["executor_id"], any(""))
			})
		}
	})

	t.Run("a task an older binary closed with its lock left on gets no worker, while its open twin does", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		for id, status := range map[string]string{
			"T-closed": TaskStatusTerminated, "T-open": TaskStatusInProgress,
		} {
			dalPutTask(t, d, Task{
				ID: id, Title: "dispatched before an older binary closed it", Inputs: map[string]any{},
				Status: status, Lock: TaskLockReassigning,
				Priority: TaskPriorityMid, ExecutorKind: TaskExecutorOutsource,
				ReassignedFrom: "kip", ReassignedFromKind: TaskExecutorStaff,
				OutsourceRuntime: RuntimeClaude, OutsourceModel: "sonnet", OutsourceEffort: "medium",
				OutsourceDispatched: true,
				CreatorID:           wireOwnerID, CreatedTS: 1700000000, UpdatedTS: nowSecs(),
			})
		}

		api.runOutsourceTick(nowSecs())

		workers, err := d.ListOutsourceWorkers()
		if err != nil {
			t.Fatalf("ListOutsourceWorkers: %v", err)
		}
		if len(workers) != 1 || workers[0].TaskID != "T-open" {
			t.Fatalf("workers = %+v, want exactly one, bound to T-open", workers)
		}
	})

	t.Run("a queued task waits only while a task it depends on is open", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		dalPutManual(t, d, TaskManual{TypeKey: "tm-dep", Fields: "[]",
			Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet","copies":0}`})
		for id, status := range map[string]string{
			"T-blocker-open": TaskStatusReadyForDone, "T-blocker-closed": TaskStatusDone,
		} {
			dalPutTask(t, d, Task{ID: id, Title: "x", Inputs: map[string]any{}, Status: status,
				Priority: TaskPriorityMid, ExecutorKind: TaskExecutorStaff, ExecutorID: "kip"})
		}
		for id, blocker := range map[string]string{
			"T-held": "T-blocker-open", "T-freed": "T-blocker-closed", "T-dangling": "T-404",
		} {
			outsourceSchedTestQueuedTask(t, d, id, "tm-dep")
			dalAddDep(t, d, id, blocker)
		}
		dalAddDep(t, d, "T-held", "T-blocker-closed")

		api.runOutsourceTick(1700000100)

		apiWantValue(t, "tasks with a worker", any(outsourceSchedTestStaffedTasks(t, d)),
			any(map[string]bool{"T-freed": true, "T-dangling": true}))
	})

	t.Run("a worker already on a task of the type counts toward that type's copies", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		for _, typeKey := range []string{"tm-full", "tm-free"} {
			dalPutManual(t, d, TaskManual{TypeKey: typeKey, Fields: "[]",
				Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet","copies":1}`})
			outsourceSchedTestQueuedTask(t, d, "T-queued-"+typeKey, typeKey)
		}
		dalPutTask(t, d, Task{ID: "T-running", TypeKey: "tm-full", Title: "x", Inputs: map[string]any{},
			Status: TaskStatusInProgress, Priority: TaskPriorityMid,
			ExecutorKind: TaskExecutorOutsource, ExecutorID: "ow-running"})
		if err := d.PutOutsourceWorker(OutsourceWorker{
			ID: "ow-running", Codename: "O-1", TaskID: "T-running", Status: WorkerStatusAssigned,
			Runtime: "claude", Model: "sonnet", Effort: "medium",
		}); err != nil {
			t.Fatalf("PutOutsourceWorker: %v", err)
		}

		api.runOutsourceTick(1700000100)

		apiWantValue(t, "tasks with a worker", any(outsourceSchedTestStaffedTasks(t, d)),
			any(map[string]bool{"T-running": true, "T-queued-tm-free": true}))
	})

	t.Run("a closed task that kept its lock still gives up its outsource predecessor past the handover timeout", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		dalPutTask(t, d, Task{ID: "T-closed", Title: "x", Inputs: map[string]any{},
			Status: TaskStatusTerminated, Lock: TaskLockReassigning, Priority: TaskPriorityMid,
			ExecutorKind: TaskExecutorStaff, ExecutorID: "kip",
			ReassignedFrom: "ow-pred", ReassignedFromKind: TaskExecutorOutsource, UpdatedTS: 1700000000})
		dalPutTask(t, d, Task{ID: "T-open", Title: "x", Inputs: map[string]any{},
			Status: TaskStatusInProgress, Priority: TaskPriorityMid,
			ExecutorKind: TaskExecutorStaff, ExecutorID: "kip"})
		if err := d.PutOutsourceWorker(OutsourceWorker{
			ID: "ow-pred", Codename: "O-1", TaskID: "T-open", Status: WorkerStatusAssigned,
			Runtime: "claude", Model: "sonnet", Effort: "medium",
		}); err != nil {
			t.Fatalf("PutOutsourceWorker: %v", err)
		}

		api.runOutsourceTick(nowSecs())

		_, member := apiJSON(t, h, "GET", "/api/members/ow-pred", owner, "")
		if member["status"] != "released" || member["roster_status"] != "removed" {
			t.Fatalf("want released/removed, got %v/%v", member["status"], member["roster_status"])
		}
	})

	t.Run("a worker whose bound task is closed or missing is released by the tick, and one on an open task is not", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestListen(t, api, ServerSelfHost)
		for _, task := range []Task{
			{ID: "T-closed", Status: TaskStatusTerminated, Lock: TaskLockReassigning, ExecutorID: "ow-stuck", ClosedTS: 1700000000},
			{ID: "T-open", Status: TaskStatusInProgress, ExecutorID: "ow-working"},
			{ID: "T-closing", Status: TaskStatusReadyForDone, ExecutorID: "ow-closing"},
		} {
			task.Title, task.Inputs, task.Priority = "x", map[string]any{}, TaskPriorityMid
			task.ExecutorKind, task.CreatorID = TaskExecutorOutsource, wireOwnerID
			task.CreatedTS, task.UpdatedTS = 1700000000, 1700000000
			dalPutTask(t, d, task)
		}
		for id, taskID := range map[string]string{
			"ow-stuck": "T-closed", "ow-orphan": "T-404", "ow-working": "T-open", "ow-closing": "T-closing",
		} {
			if err := d.PutOutsourceWorker(OutsourceWorker{
				ID: id, Codename: "O-" + id, TaskID: taskID, Status: WorkerStatusAssigned,
				Runtime: "claude", Model: "sonnet", Effort: "medium",
			}); err != nil {
				t.Fatalf("PutOutsourceWorker(%s): %v", id, err)
			}
		}

		api.runOutsourceTick(nowSecs())

		state := func(id string) string {
			_, member := apiJSON(t, h, "GET", "/api/members/"+id, owner, "")
			return member["status"].(string) + "/" + member["roster_status"].(string)
		}
		for id, want := range map[string]string{
			"ow-stuck": "released/removed", "ow-orphan": "released/removed",
			"ow-working": "assigned/active", "ow-closing": "assigned/active",
		} {
			if got := state(id); got != want {
				t.Fatalf("%s after the tick = %s, want %s", id, got, want)
			}
		}
		stopped := map[string]bool{}
		for _, frame := range api.hub.DrainWardenCommands(ServerSelfHost) {
			if rpc, args := decodeWardenFrame(t, frame.Frame); rpc == reconcileCmdStop {
				stopped[args["member_id"].(string)] = true
			}
		}
		apiWantValue(t, "workers sent a stop", any(stopped),
			any(map[string]bool{"ow-stuck": true, "ow-orphan": true}))
	})

	t.Run("past the handover timeout an outsource predecessor is released and loses the hold", func(t *testing.T) {
		f := newHandoverFixture(t)
		f.must(t, "POST", "/api/tasks", f.owner,
			`{"title":"Contracted out","target":{"kind":"outsource","model":"sonnet","effort":"high"}}`)
		_, task := apiJSON(t, f.h, "GET", "/api/tasks/T-3", f.owner, "")
		worker, _ := task["executor_id"].(string)
		if !strings.HasPrefix(worker, "ow-") {
			t.Fatalf("fixture: want a bound worker on T-3, got %v", task)
		}
		pred := apiTestAgentToken(t, f.api, worker, "")
		f.must(t, "POST", "/api/tasks/T-3/plan", pred, `{"steps":[{"name":"a","dod":"d"},{"name":"b","dod":"d"}]}`)
		f.must(t, "POST", "/api/tasks/T-3/reassign", f.owner, `{"target":{"kind":"staff","member_id":"rex"}}`)
		_, task = apiJSON(t, f.h, "GET", "/api/tasks/T-3", f.owner, "")
		steps := task["steps"].([]any)
		stepA, _ := steps[0].(map[string]any)["id"].(string)

		f.api.runOutsourceTick(nowSecs() + 1801)

		_, member := apiJSON(t, f.h, "GET", "/api/members/"+worker, f.owner, "")
		if member["status"] != "released" || member["roster_status"] != "removed" {
			t.Fatalf("the reaped predecessor: want released/removed, got %v/%v", member["status"], member["roster_status"])
		}
		for _, door := range []struct{ method, path, body string }{
			{"POST", "/api/tasks/T-3/priority", `{"priority":"high"}`},
			{"POST", "/api/tasks/T-3/steps/" + stepA + "/note", `{"note":"late"}`},
			{"POST", "/api/tasks/T-3/steps/" + stepA + "/status", `{"status":"done"}`},
			{"POST", "/api/tasks/T-3/artifact", `{"kind":"link","name":"x","url":"https://example.com/x"}`},
			{"POST", "/api/tasks/T-3/claim", ""},
		} {
			rec := apiRequest(t, f.h, door.method, door.path, pred, door.body)
			if rec.Code != 401 || len(rec.Header().Values("X-OC-Auth-Refusal")) != 0 {
				t.Fatalf("%s %s by the reaped predecessor: want an unmarked 401, got %d %q %s",
					door.method, door.path, rec.Code, rec.Header().Values("X-OC-Auth-Refusal"), rec.Body.String())
			}
			apiWantError(t, apiTestDecodeJSONBody(t, rec), "unauthorized",
				"member '"+worker+"' has left the roster; its credentials are no longer valid")
			if door.path == "/api/tasks/T-3/claim" {
				continue
			}
			status, data := apiJSON(t, f.h, door.method, door.path, f.successor, door.body)
			if status != 403 {
				t.Fatalf("%s %s by the successor: want 403, got %d %v", door.method, door.path, status, data)
			}
			apiWantError(t, data, "forbidden", "caller is not the task's executor")
		}
		f.must(t, "POST", "/api/tasks/T-3/claim", f.successor, "")
		f.must(t, "POST", "/api/tasks/T-3/priority", f.successor, `{"priority":"high"}`)
	})

	t.Run("the handover timeout follows the station setting", func(t *testing.T) {
		f := newHandoverFixture(t)
		f.must(t, "PATCH", "/api/settings", f.owner, `{"reassign_handover_timeout_secs":120}`)
		f.must(t, "POST", "/api/tasks", f.owner,
			`{"title":"Contracted out","target":{"kind":"outsource","model":"sonnet","effort":"high"}}`)
		_, task := apiJSON(t, f.h, "GET", "/api/tasks/T-3", f.owner, "")
		worker, _ := task["executor_id"].(string)
		f.must(t, "POST", "/api/tasks/T-3/reassign", f.owner, `{"target":{"kind":"staff","member_id":"rex"}}`)
		row, err := f.api.dal.GetTask("T-3")
		if err != nil || row == nil {
			t.Fatalf("GetTask: %v", err)
		}
		state := func() string {
			_, member := apiJSON(t, f.h, "GET", "/api/members/"+worker, f.owner, "")
			return member["status"].(string) + "/" + member["roster_status"].(string)
		}

		f.api.runOutsourceTick(row.UpdatedTS + 119)
		if got := state(); got != "assigned/active" {
			t.Fatalf("at 119s the predecessor must stay live, got %s", got)
		}
		f.api.runOutsourceTick(row.UpdatedTS + 120)
		if got := state(); got != "released/removed" {
			t.Fatalf("at 120s the predecessor must be reclaimed, got %s", got)
		}
	})

	t.Run("before the handover timeout an outsource predecessor keeps the hold", func(t *testing.T) {
		f := newHandoverFixture(t)
		f.must(t, "POST", "/api/tasks", f.owner,
			`{"title":"Contracted out","target":{"kind":"outsource","model":"sonnet","effort":"high"}}`)
		_, task := apiJSON(t, f.h, "GET", "/api/tasks/T-3", f.owner, "")
		worker, _ := task["executor_id"].(string)
		pred := apiTestAgentToken(t, f.api, worker, "")
		f.must(t, "POST", "/api/tasks/T-3/reassign", f.owner, `{"target":{"kind":"staff","member_id":"rex"}}`)

		f.api.runOutsourceTick(nowSecs() + 1740)

		_, member := apiJSON(t, f.h, "GET", "/api/members/"+worker, f.owner, "")
		if member["status"] != "assigned" || member["roster_status"] != "active" {
			t.Fatalf("the predecessor must stay live, got %v/%v", member["status"], member["roster_status"])
		}
		f.must(t, "POST", "/api/tasks/T-3/priority", pred, `{"priority":"high"}`)
	})
}

func TestOutsourceTickNow(t *testing.T) {
	cases := []struct {
		name         string
		noOutsource  bool
		wantAssigned bool
	}{
		{name: "the disabled producer does not mint a worker", noOutsource: true, wantAssigned: false},
		{name: "the enabled producer runs the immediate assignment tick", noOutsource: false, wantAssigned: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			api, _, d, _ := newAPITestServer(t)
			manual := TaskManual{
				TypeKey:  "tm-event",
				Fields:   "[]",
				Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet"}`,
			}
			dalPutManual(t, d, manual)
			task := outsourceSchedTestQueuedTask(t, d, "T-event", manual.TypeKey)
			api.noOutsource = tc.noOutsource

			api.outsourceTickNow()

			gotTask, err := d.GetTask(task.ID)
			if err != nil {
				t.Fatalf("GetTask: %v", err)
			}
			workers, err := d.ListOutsourceWorkers()
			if err != nil {
				t.Fatalf("ListOutsourceWorkers: %v", err)
			}
			assigned := gotTask != nil && strings.HasPrefix(gotTask.ExecutorID, "ow-")
			if assigned != tc.wantAssigned {
				t.Fatalf("assigned = %v from task %+v, want %v", assigned, gotTask, tc.wantAssigned)
			}
			wantWorkers := 0
			if tc.wantAssigned {
				wantWorkers = 1
			}
			if len(workers) != wantWorkers {
				t.Fatalf("worker count = %d, want %d", len(workers), wantWorkers)
			}
		})
	}
}
