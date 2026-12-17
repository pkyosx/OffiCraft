// Skeleton generated from server/ocserverd/lifecycle_tick.go by gen_test_skeletons.py.
// Every case is a t.Skip placeholder: fill the body, keep or rewrite the name.

package main

import (
	"reflect"
	"testing"
	"time"
)

func TestRunLifecycleTick(t *testing.T) {
	t.Run("the reconcile kill switch leaves outsource assignment running", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		lifecycleTickTestQueue(t, d, "T-lifecycle-outsource")
		api.noReconcile = true

		api.runLifecycleTick(1700000100)

		gotTask, err := d.GetTask("T-lifecycle-outsource")
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		if gotTask == nil || gotTask.ExecutorID == "" {
			t.Fatalf("task after outsource half = %+v, want an assigned executor", gotTask)
		}
		workers, err := d.ListOutsourceWorkers()
		if err != nil {
			t.Fatalf("ListOutsourceWorkers: %v", err)
		}
		if len(workers) != 1 {
			t.Fatalf("worker count = %d, want 1", len(workers))
		}
	})

	t.Run("the outsource kill switch leaves reconcile dispatching staff", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		mira, err := d.GetMember(seedMiraID)
		if err != nil || mira == nil {
			t.Fatalf("GetMember(mira): %v (%+v)", err, mira)
		}
		mira.DesiredState = DesiredStateOnline
		if err := d.putMemberWholeRowForTest(*mira); err != nil {
			t.Fatalf("PutMember(mira): %v", err)
		}
		warden, err := api.hub.Connect(ServerSelfHost, ServerSelfHost)
		if err != nil {
			t.Fatalf("hub.Connect(server-self): %v", err)
		}
		t.Cleanup(func() { api.hub.Disconnect(warden) })
		api.noOutsource = true

		api.runLifecycleTick(1700000100)

		commands := api.hub.DrainWardenCommands(ServerSelfHost)
		if len(commands) != 1 {
			t.Fatalf("warden command count = %d, want 1", len(commands))
		}
		pending, ok := api.receiptPending[seedMiraID]
		if !ok || pending.RPC != reconcileCmdStart || pending.Deadline != 1700000250 {
			t.Fatalf("receipt watch = %+v, want start deadline 1700000250", pending)
		}
		workers, err := d.ListOutsourceWorkers()
		if err != nil {
			t.Fatalf("ListOutsourceWorkers: %v", err)
		}
		if len(workers) != 0 {
			t.Fatalf("workers after disabled outsource half = %d, want 0", len(workers))
		}
	})

	t.Run("one offline outsource row receives one start in a whole lifecycle cycle", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		workerID := "ow-one-start"
		if err := d.PutTask(Task{
			ID: "T-one-start", Title: "One start", Inputs: map[string]any{},
			Status: TaskStatusNotStarted, Priority: TaskPriorityHigh,
			ExecutorKind: TaskExecutorOutsource, ExecutorID: workerID,
			CreatorID: wireOwnerID, CreatedTS: 1700000000, UpdatedTS: 1700000000,
		}); err != nil {
			t.Fatalf("PutTask: %v", err)
		}
		if err := d.PutOutsourceWorker(OutsourceWorker{
			ID: workerID, Codename: "OneStart", TaskID: "T-one-start",
			Status: WorkerStatusActive, Runtime: RuntimeClaude, Model: "sonnet",
			Effort: "medium", DesiredState: DesiredStateOnline,
			DesiredMachineID: ServerSelfHost,
		}); err != nil {
			t.Fatalf("PutOutsourceWorker: %v", err)
		}
		warden, err := api.hub.Connect(ServerSelfHost, ServerSelfHost)
		if err != nil {
			t.Fatalf("hub.Connect(server-self): %v", err)
		}
		t.Cleanup(func() { api.hub.Disconnect(warden) })
		api.workerSpawnTarget[workerID] = ServerSelfHost

		api.runLifecycleTick(1700000100)

		frames := wsDrainWardenFrames(t, api, ServerSelfHost)
		if len(frames) != 1 {
			t.Fatalf("warden command count = %d, want exactly one start: %+v", len(frames), frames)
		}
		data, _ := frames[0]["data"].(map[string]any)
		args, _ := data["args"].(map[string]any)
		if data["rpc"] != reconcileCmdStart || args["member_id"] != workerID {
			t.Fatalf("warden command = %+v, want one start for %s", frames[0], workerID)
		}
	})
}

func TestStartLifecycleCadence(t *testing.T) {
	api := &apiServer{}
	api.startLifecycleCadence(time.Hour)
}

func lifecycleTickTestQueue(t *testing.T, d *DAL, taskID string) {
	t.Helper()
	manual := TaskManual{
		TypeKey:  "tm-lifecycle-tick",
		Fields:   "[]",
		Assignee: `{"kind":"outsource","runtime":"claude","model":"sonnet"}`,
	}
	if err := d.PutTaskManual(manual); err != nil {
		t.Fatalf("PutTaskManual: %v", err)
	}
	if err := d.PutTask(Task{
		ID: taskID, TypeKey: manual.TypeKey, Title: "Lifecycle tick task",
		Inputs: map[string]any{}, Status: TaskStatusNotStarted, Priority: TaskPriorityHigh,
		ExecutorKind: TaskExecutorOutsource, CreatorID: wireOwnerID,
		CreatedTS: 1700000000, UpdatedTS: 1700000000,
	}); err != nil {
		t.Fatalf("PutTask: %v", err)
	}
}

func TestPublishWakeExpiry(t *testing.T) {
	deltasOf := func(t *testing.T, dashboard *apiTestListener, id string) int {
		t.Helper()
		n := 0
		for raw := dashboard.l.pop(); raw != nil; raw = dashboard.l.pop() {
			data, _ := apiDecodeSSEFrame(t, raw)["data"].(map[string]any)
			if data["key"] == "owner::"+id {
				n++
			}
		}
		return n
	}

	t.Run("a worker's wake bounced off a session still alive tells the cockpit once, at the first tick after it stops reading as waking", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.noReconcile = true
		apiTestStoppedWorker(t, api, h, d, owner)
		apiTestWorkerWantedOnline(t, d, "ow-abc123")
		t0 := nowSecs()
		api.runLifecycleTick(t0)
		apiTestIngest(t, h, apiTestAgentToken(t, api, ServerSelfHost, ServerSelfHost),
			`{"command_result":{"rpc":"start","member_id":"ow-abc123","ok":false,`+
				`"reason":"session_already_exists: tmux session \"member-ow-abc123\" is already live","at":"`+
				time.Now().UTC().Format(time.RFC3339)+`"}}`)
		dashboard := apiTestListen(t, api, "")

		var told []int
		for at := 30.0; at <= 210; at += 30 {
			api.runLifecycleTick(t0 + at)
			told = append(told, deltasOf(t, dashboard, "ow-abc123"))
		}

		want := []int{0, 0, 0, 0, 1, 0, 0}
		if !reflect.DeepEqual(told, want) {
			t.Fatalf("deltas per 30s tick = %v, want %v", told, want)
		}
	})

	t.Run("a worker whose wakes keep failing for the same reason tells the cockpit at each start and each expiry", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		api.noReconcile = true
		apiTestStoppedWorker(t, api, h, d, owner)
		apiTestWorkerWantedOnline(t, d, "ow-abc123")
		dashboard := apiTestListen(t, api, "")
		t0 := nowSecs()

		var told []int
		for at := 0.0; at <= 420; at += 30 {
			api.runLifecycleTick(t0 + at)
			wsDrainWardenFrames(t, api, ServerSelfHost)
			wsDrainWardenFrames(t, api, "m-box")
			told = append(told, deltasOf(t, dashboard, "ow-abc123"))
		}

		want := []int{1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0}
		if !reflect.DeepEqual(told, want) {
			t.Fatalf("deltas per 30s tick = %v, want %v", told, want)
		}
	})
	t.Run("a member whose machine is gone when the station restarts mid-wake tells the cockpit when the wake expires", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		api.noOutsource = true
		apiTestRunner(t, api, d, DesiredStateOnline)
		t0 := nowSecs()
		api.runLifecycleTick(t0)
		restarted, _, _, _ := apiTestStackOn(t, d, true)
		restarted.noOutsource = true
		restarted.runLifecycleTick(t0 + 30)
		dashboard := apiTestListen(t, restarted, "")

		var told []int
		for at := 60.0; at <= 210; at += 30 {
			restarted.runLifecycleTick(t0 + at)
			told = append(told, deltasOf(t, dashboard, "runner"))
		}

		want := []int{0, 0, 0, 1, 0, 0}
		if !reflect.DeepEqual(told, want) {
			t.Fatalf("deltas per 30s tick = %v, want %v", told, want)
		}
	})
}
