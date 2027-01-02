package main

import (
	"fmt"
	"testing"
)

type stampedStep struct {
	name              string
	status            string
	started, finished float64
	wantWaited        any
	wantWorked        any
}

// TestTaskStepTimes reads every step's times back through both read endpoints.
// The stamps are written over a real task because the endpoints that set them
// use the wall clock.
func TestTaskStepTimes(t *testing.T) {
	readStepTimes := func(t *testing.T, created, closed float64, steps []stampedStep) (view, single []map[string]any) {
		t.Helper()
		api, h, _, owner := newAPITestServer(t)
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)
		agent := apiTestAgentToken(t, api, "kip", "")
		plan := ""
		for i, st := range steps {
			if i > 0 {
				plan += ","
			}
			plan += fmt.Sprintf(`{"name":%q,"dod":"done"}`, st.name)
		}
		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/plan", agent, `{"steps":[`+plan+`]}`); status != 200 {
			t.Fatalf("submit the plan: %d %v", status, data)
		}

		task, err := api.dal.GetTask("T-1")
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		task.CreatedTS = created
		if closed > 0 {
			task.Status, task.ClosedTS = TaskStatusDone, closed
		}
		if err := api.dal.PutTask(*task); err != nil {
			t.Fatalf("PutTask: %v", err)
		}
		rows, err := api.dal.ListTaskSteps("T-1")
		if err != nil {
			t.Fatalf("ListTaskSteps: %v", err)
		}
		for i, row := range rows {
			row.Status, row.StartedTS, row.FinishedTS = steps[i].status, steps[i].started, steps[i].finished
			if err := api.dal.PutTaskStep(row); err != nil {
				t.Fatalf("PutTaskStep: %v", err)
			}
		}

		status, data := apiJSON(t, h, "GET", "/api/tasks/T-1", owner, "")
		if status != 200 {
			t.Fatalf("read the task: %d %v", status, data)
		}
		for _, raw := range data["steps"].([]any) {
			fromTask := raw.(map[string]any)
			view = append(view, fromTask)
			status, detail := apiJSON(t, h, "GET", "/api/tasks/T-1/steps/"+fromTask["id"].(string), owner, "")
			if status != 200 {
				t.Fatalf("read the step: %d %v", status, detail)
			}
			single = append(single, detail)
		}
		if len(view) != len(steps) {
			t.Fatalf("want %d steps, got %d", len(steps), len(view))
		}
		return view, single
	}

	cases := []struct {
		name   string
		closed float64
		steps  []stampedStep
	}{
		{"the first step waited since the task was created", 0, []stampedStep{
			{"first", "done", 1120, 1500, 120, 380},
		}},
		{"a gap between two steps is the later one's wait, under a minute included", 0, []stampedStep{
			{"first", "done", 1100, 1200, 100, 100},
			{"after a gap", "done", 1500, 1560, 300, 60},
			{"soon after", "done", 1590.5, 1600, 30.5, 9.5},
			{"right after", "done", 1600, 1700, 0, 100},
		}},
		{"a step that starts while another is still running waited 0", 0, []stampedStep{
			{"long", "done", 1100, 1400, 100, 300},
			{"inside", "done", 1200, 1300, 0, 100},
			{"after both", "done", 1450, 1500, 50, 50},
		}},
		{"steps that start at the same moment report the same wait", 0, []stampedStep{
			{"left", "done", 1300, 1400, 300, 100},
			{"right", "done", 1300, 1350, 300, 50},
		}},
		{"a step marked done without a start has neither time, and the next step waited since it was marked", 0, []stampedStep{
			{"first", "done", 1100, 1200, 100, 100},
			{"never started", "done", 0, 1260, nil, nil},
			{"next", "done", 1300, 1310, 40, 10},
		}},
		{"the first step marked done without a start ends the wait since the task was created", 0, []stampedStep{
			{"never started", "done", 0, 1260, nil, nil},
			{"next", "done", 1300, 1310, 40, 10},
		}},
		{"a step marked done without a start while another is running has neither time and does not end the other's shield", 0, []stampedStep{
			{"running", "done", 1100, 1400, 100, 300},
			{"never started", "done", 0, 1260, nil, nil},
			{"meanwhile", "done", 1300, 1350, 0, 50},
			{"after", "done", 1450, 1500, 50, 50},
		}},
		{"a step that has not started has neither time and does not affect the others", 0, []stampedStep{
			{"later", "pending", 0, 0, nil, nil},
			{"first", "done", 1100, 1200, 100, 100},
		}},
		{"a step left running when the task was closed ends at the close", 1700, []stampedStep{
			{"left running", "in_progress", 1100, 0, 100, 600},
			{"started meanwhile", "waiting_external", 1500, 0, 0, 200},
			{"never reached", "pending", 0, 0, nil, nil},
		}},
		{"a superseded step that had started counts like any other", 0, []stampedStep{
			{"replaced", "superseded", 1100, 1300, 100, 200},
			{"new plan", "done", 1350, 1400, 50, 50},
		}},
		{"a superseded step that never started has neither time, and being replaced does not end anyone's wait", 0, []stampedStep{
			{"replaced", "superseded", 0, 1300, nil, nil},
			{"new plan", "done", 1350, 1400, 350, 50},
		}},
		{"stamps that run backwards give 0, never a negative time", 0, []stampedStep{
			{"before the task", "done", 900, 890, 0, 0},
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			view, single := readStepTimes(t, 1000, tc.closed, tc.steps)
			for i, want := range tc.steps {
				for face, got := range map[string]map[string]any{"get_task": view[i], "get_task_step": single[i]} {
					at := face + " " + want.name
					apiWantValue(t, at+" waited_before_start_secs", got["waited_before_start_secs"], want.wantWaited)
					apiWantValue(t, at+" worked_secs", got["worked_secs"], want.wantWorked)
				}
			}
		})
	}

	t.Run("a step running on an open task has worked until now, and shields the steps that start meanwhile", func(t *testing.T) {
		now := nowSecs()
		view, single := readStepTimes(t, now-4000, 0, []stampedStep{
			{name: "running", status: "in_progress", started: now - 3600},
			{name: "started meanwhile", status: "waiting_external", started: now - 600},
		})
		for face, got := range map[string][]map[string]any{"get_task": view, "get_task_step": single} {
			apiWantValue(t, face+" second waited", got[1]["waited_before_start_secs"], 0)
			for i, want := range []struct{ low, high float64 }{{3600, 3660}, {600, 660}} {
				worked, _ := got[i]["worked_secs"].(float64)
				if worked < want.low || worked > want.high {
					t.Errorf("%s step %d worked_secs = %v, want between %v and %v", face, i, got[i]["worked_secs"], want.low, want.high)
				}
			}
			waited, _ := got[0]["waited_before_start_secs"].(float64)
			if waited < 399.99 || waited > 400.01 {
				t.Errorf("%s first waited_before_start_secs = %v, want 400", face, got[0]["waited_before_start_secs"])
			}
		}
	})
}
