package main

// stepTimes is computed on every read and never stored; nil means "does not
// apply", not zero.
type stepTimes struct {
	WaitedBeforeStartSecs *float64 `json:"waited_before_start_secs"`
	WorkedSecs            *float64 `json:"worked_secs"`
}

type stepSpan struct {
	stepID                 string
	start, end             float64
	markedDoneWithoutStart bool
}

// taskStepTimes answers every step's times by step id. A step without a recorded
// start has no entry, so a lookup gives the zero stepTimes: both nil.
func taskStepTimes(t Task, steps []TaskStep, now float64) map[string]stepTimes {
	spans := startedStepSpans(t, steps, now)
	out := map[string]stepTimes{}
	for _, span := range spans {
		// The time before it was marked done may have been work on it, so calling
		// that time idle would be a guess.
		if span.markedDoneWithoutStart {
			continue
		}
		waited := idleSecsBefore(span.start, spans, t.CreatedTS)
		worked := max(0, span.end-span.start)
		out[span.stepID] = stepTimes{WaitedBeforeStartSecs: &waited, WorkedSecs: &worked}
	}
	return out
}

func startedStepSpans(t Task, steps []TaskStep, now float64) []stepSpan {
	var spans []stepSpan
	for _, st := range steps {
		span := stepSpan{stepID: st.ID, start: st.StartedTS, end: st.FinishedTS}
		if span.start == 0 && st.Status == StepStatusDone {
			span.start = st.FinishedTS
			span.markedDoneWithoutStart = true
		}
		// This also drops a superseded step that never started: its finished_ts
		// is when a new plan replaced it, not the end of any work.
		if span.start == 0 {
			continue
		}
		if span.end == 0 {
			span.end = now
			if t.ClosedTS > 0 {
				span.end = t.ClosedTS
			}
		}
		spans = append(spans, span)
	}
	return spans
}

// idleSecsBefore: only steps that started earlier count, so steps starting at
// the same moment all report the same wait.
func idleSecsBefore(start float64, spans []stepSpan, taskCreatedTS float64) float64 {
	idleSince := taskCreatedTS
	endedBefore := false
	for _, other := range spans {
		if other.start >= start {
			continue
		}
		if other.end > start {
			return 0
		}
		if !endedBefore || other.end > idleSince {
			idleSince, endedBefore = other.end, true
		}
	}
	return max(0, start-idleSince)
}
