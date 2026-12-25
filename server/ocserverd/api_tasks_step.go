package main

import (
	"net/http"
	"slices"
)

// GET /api/tasks/{task_id}/steps/{step_id} — MCP get_task_step. Serves exactly one
// step and no task fields: step notes came off the task projection by owner ruling
// (rc-4c8065fb30a5) and are fetched here on demand.
//
// Authz is deliberately the same read floor as GET /api/tasks/{task_id} (routes.go):
// a stricter rule here closes nothing while get_task serves the same note.
func (s *apiServer) HandleGetTaskStepApiTasksTaskIdStepsStepIdGet(w http.ResponseWriter, r *http.Request, taskId string, stepId string) {
	t, err := s.resolveTask(taskId)
	if err != nil {
		writeResolveError(w, err, "task", taskId)
		return
	}
	steps, err := s.dal.ListTaskSteps(t.ID)
	if err != nil {
		internalError(w, err)
		return
	}
	at := slices.IndexFunc(steps, func(st TaskStep) bool { return st.ID == stepId })
	if at < 0 {
		writeError(w, http.StatusNotFound, "step '"+stepId+"' not found")
		return
	}
	step := steps[at]
	// Same read-time card join and step times as newTaskDTO, so the two faces of one step agree.
	cardStatus := s.replyCardStatusesForSteps([]TaskStep{step})
	times := taskStepTimes(*t, steps, nowSecs())
	writeJSON(w, http.StatusOK, newTaskStepDetailDTO(step, cardStatus, s.stepNoteCap(), times[step.ID]))
}
