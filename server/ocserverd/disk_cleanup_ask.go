package main

import (
	"fmt"
	"log"
	"net/http"
	"strconv"
	"time"
)

const (
	diskCleanupManualKey = "builtin-disk-cleanup"

	diskCleanupMachineOfflineMsg = "the machine is offline, so its disk cannot be cleaned up"
	diskCleanupNotMeasuredMsg    = "the machine's disk usage has not been measured yet"
)

func (s *apiServer) HandleAskDiskCleanupApiMachinesMachineIdDiskCleanupAskAssistantPost(w http.ResponseWriter, r *http.Request, machineId string) {
	m, err := s.resolveMachine(machineId)
	if err != nil {
		writeResolveError(w, err, "machine", machineId)
		return
	}
	if !s.hub.IsOnline(m.ID) {
		writeError(w, http.StatusConflict, diskCleanupMachineOfflineMsg)
		return
	}
	usage := machineDiskUsage(entryObj(s.telemetry.Get(m.ID), "disk_usage"),
		s.serverDisk.Load(), m.ID == ServerSelfHost, nil)
	if usage == nil || usage.MeasuredAt == nil || usage.TotalBytes == nil {
		writeError(w, http.StatusConflict, diskCleanupNotMeasuredMsg)
		return
	}
	measured := strconv.FormatFloat(*usage.MeasuredAt, 'f', -1, 64)
	outcome, err := s.askAssistant(&s.diskCleanupAsks, m.ID, measured, func(string) (assistantAskMessage, error) {
		names, err := s.dal.MachineDisplayNames()
		if err != nil {
			return assistantAskMessage{}, err
		}
		return assistantAskMessage{
			Body: diskCleanupAskBody(names[m.ID], m.ID, *usage),
			Meta: map[string]any{"disk_cleanup": map[string]any{"machine_id": m.ID}},
		}, nil
	})
	if err != nil {
		writeAskAssistantError(w, err)
		return
	}
	if outcome == assistantAskSent {
		log.Printf("[disk] asked the assistant to clean up machine %s", m.ID)
	}
	writeJSON(w, http.StatusOK, machineDiskCleanupAskResultDTO{Outcome: outcome})
}

// Every member is told to open a card before it creates any task. The Owner
// ruled that choosing "Clean up" already is that confirmation, so the message
// has to say it.
func diskCleanupAskBody(name, id string, u machineDiskUsageDTO) string {
	manual, _ := builtinTaskManualFor(diskCleanupManualKey)
	disk := ""
	if u.DiskFreeBytes != nil && u.DiskTotalBytes != nil {
		disk = fmt.Sprintf(", and %s of the disk's %s is free", diskSizeText(*u.DiskFreeBytes), diskSizeText(*u.DiskTotalBytes))
	}
	measured := time.Unix(int64(*u.MeasuredAt), 0).UTC().Format(time.RFC3339)
	return "[OffiCraft system notice]\n\n" +
		"The Owner chose \"Clean up\" in the Disk column of Monitor › Machines and asks you to free disk space on " +
		channelMachineLabel(name, id) + ". OffiCraft uses " + diskSizeText(*u.TotalBytes) + " there" + disk +
		" (measured at " + measured + ").\n\n" +
		"Create a task with the built-in task manual \"" + manual.DisplayName + "\" (type_key " + manual.TypeKey +
		"), with its field machine set to " + id + ", and follow the manual. If that manual already has an unfinished task for " +
		"this machine, continue that one instead.\n\n" +
		"The Owner's choice is the confirmation for creating this task, so do not open a card for that. It does not approve " +
		"deleting anything: the Owner approves the list first, as the manual says. Tell the Owner in chat when you start."
}

// diskSizeText matches the Disk column (frontend/src/lib/bytes.ts), so the
// Owner and the assistant read the same number.
func diskSizeText(bytes int) string {
	units := []string{"KB", "MB", "GB", "TB"}
	value, unit := float64(bytes)/1024, 0
	for unit < len(units)-1 && value >= 1023.95 {
		value /= 1024
		unit++
	}
	return fmt.Sprintf("%.1f %s", value, units[unit])
}
