package main

// What the Owner reads when an update did not pass OffiCraft's signature check:
// a release this station did not install, and a machine that did not take this
// station's programs. The wording is the Owner's; do not reword it.

import (
	"fmt"
	"maps"
	"os"
	"time"

	"shared"
)

// A release's tag and a machine's name come from outside and go to the
// assistant, which reads them as text.
const updateNoticeNameMax = 64

// releaseNotInstalledText answers a press of the update button.
func releaseNotInstalledText(problem signatureProblem, version, current, lang string) string {
	version = screenText(version, updateNoticeNameMax)
	if problem == signatureMissing {
		if lang == "zh" {
			return "站台沒有安裝 " + version + "：發佈頁上還沒有這個版本的簽章檔，可能還在上傳，請稍後再試。" +
				"站台仍在執行 " + current + "，沒有任何變動。"
		}
		return "The station did not install " + version + ": the release page has no signature file for it yet, " +
			"possibly because it is still being uploaded. Try again later. The station still runs " + current + " and nothing was changed."
	}
	if lang == "zh" {
		return "站台沒有安裝 " + version + "：這個版本沒有通過 OffiCraft 的簽章檢查，檔案可能被人換過。" +
			"站台仍在執行 " + current + "，沒有任何變動。請先不要用安裝指令重裝，那個方式不檢查簽章。"
	}
	return "The station did not install " + version + ": it did not pass OffiCraft's signature check, " +
		"so its files may have been replaced. The station still runs " + current + " and nothing was changed. " +
		"Do not reinstall with the install command for now; it does not check signatures."
}

func releaseStillUnsignedText(version, current, lang string) string {
	version = screenText(version, updateNoticeNameMax)
	if lang == "zh" {
		return "站台沒有安裝 " + version + "：發佈頁上超過 1 小時都沒有這個版本的簽章檔，所以無法確認它是不是 OffiCraft 發佈的。" +
			"站台仍在執行 " + current + "，沒有任何變動，會繼續自動重試。請先不要用安裝指令重裝，那個方式不檢查簽章。"
	}
	return "The station did not install " + version + ": for over an hour the release page has had no signature file for it, " +
		"so the station cannot tell whether OffiCraft released it. The station still runs " + current + ", nothing was changed, " +
		"and it keeps trying. Do not reinstall with the install command for now; it does not check signatures."
}

func (s *apiServer) tellOwnerReleaseNotInstalled(fail *upgradeFailure) {
	lang := s.displayLanguageSnapshot()
	text := releaseNotInstalledText(fail.signature, fail.version, appVersion, lang)
	if fail.signature == signatureMissing {
		text = releaseStillUnsignedText(fail.version, appVersion, lang)
	}
	s.relayNoticeToOwner(text, lang, map[string]any{"release_not_installed": map[string]any{
		"version": fail.version, "reason": string(fail.signature),
	}})
}

// applySelfUpdate stores one self_update report and answers the reason of a
// refusal the Owner has not been told of, "" for none. A refusal is added to
// what the machine's last swap reported; the next report without one replaces
// both. One notice per machine and reason: this process only ever has one set of
// programs to refuse, and a restarted warden may report the same refusal again.
func applySelfUpdate(entry, report map[string]any, fromMachine bool) (refusedReason string) {
	refused := report["refused"]
	if refused == nil {
		entry["self_update"] = report
		return ""
	}
	stored, _ := entry["self_update"].(map[string]any)
	merged := map[string]any{}
	maps.Copy(merged, stored)
	maps.Copy(merged, report)
	if !fromMachine {
		delete(merged, "refused")
		if old, had := stored["refused"]; had {
			merged["refused"] = old
		}
	} else if reason := updateRefusalReason(refused); reason != updateRefusalReason(stored["refused"]) {
		refusedReason = reason
	}
	entry["self_update"] = merged
	return refusedReason
}

// updateRefusalReason answers "" for anything but a refusal ocwarden sends.
func updateRefusalReason(refused any) string {
	fields, _ := refused.(map[string]any)
	reason, _ := fields["reason"].(string)
	if reason != shared.UpdateRefusedNoSignature && reason != shared.UpdateRefusedBadSignature {
		return ""
	}
	if program, sent := fields["program"]; sent && program != "ocwarden" && program != "ocagent" {
		return ""
	}
	at, _ := fields["at"].(string)
	if _, err := time.Parse(time.RFC3339, at); err != nil {
		return ""
	}
	return reason
}

func (s *apiServer) tellOwnerMachineRefusedUpdate(machineID, reason string) {
	dir, err := s.loadMachineDirectory()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[monitoring] machine names unreadable, the notice names %s by its id: %v\n", machineID, err)
	}
	lang := s.displayLanguageSnapshot()
	name := screenText(dir.name(machineID), updateNoticeNameMax)
	s.relayNoticeToOwner(machineRefusedUpdateText(reason, name, lang), lang, map[string]any{"machine_update_refused": map[string]any{
		"machine_id": machineID, "reason": reason,
	}})
}

func machineRefusedUpdateText(reason, name, lang string) string {
	if reason == shared.UpdateRefusedNoSignature {
		if lang == "zh" {
			return "機器「" + name + "」沒有換上站台提供的新程式：站台沒有提供簽章。這台機器仍在執行原本的版本。" +
				"如果站台是你自己從原始碼建的，在這台機器重跑一次安裝指令就會更新；如果不是，請先查明站台的程式是否被換過。"
		}
		return "The machine \"" + name + "\" did not take the new program from the station: the station provided no signature. " +
			"The machine still runs the version it had. If you built this station from source, run the install command on this machine again to update it; " +
			"if not, first find out whether the station's program was replaced."
	}
	if lang == "zh" {
		return "機器「" + name + "」沒有換上站台提供的新程式：它沒有通過 OffiCraft 的簽章檢查，可能在站台上或傳送途中被人換過。" +
			"這台機器仍在執行原本的版本。請先查明原因，不要在這台機器重跑安裝指令。"
	}
	return "The machine \"" + name + "\" did not take the new program from the station: it did not pass OffiCraft's signature check, " +
		"so it may have been replaced on the station or on the way. The machine still runs the version it had. " +
		"Find out why first; do not run the install command on this machine again."
}
