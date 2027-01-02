package main

// A warden reads its Claude members' screens and reports what it saw
// (AgentTelemetryIngestDTO.member_screens, claude.org_uuid). Everything a
// member or the Owner sees from that is derived HERE, from the machine's own
// report: the warden never posts as a member and never holds a member's token.

import (
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	memberScreensKey   = "member_screens"
	memberScreensTSKey = "member_screens_ts"
	// Kept apart from the claude block, which each heartbeat replaces whole: one
	// heartbeat that could not read the org must not make the next one look like a
	// first observation.
	claudeOrgKey = "claude_org"

	// The member_screens states (spec MemberScreenReportDTO.state).
	screenStateWaiting   = "usage_limit_waiting"
	screenStateContinued = "account_dialog_continued"
	screenStateStuck     = "account_dialog_stuck"
	screenStateRestarted = "org_change_restarted"
	screenStateRestartNo = "org_change_restart_stuck"

	usageLimitWaitingCode = "usage_limit_waiting"
	// Three missed heartbeats: past this a dead warden's last report no longer
	// keeps a member's warning up.
	memberScreensFreshSecs = 90
	// An episode outlives this many heartbeats in a row that do not show it: the
	// watchdog line comes and goes between retries, and each return must not
	// tell the Owner again.
	memberScreenEpisodeGraceBeats = 3

	// Everything below arrives as text read off a member's screen, or from the
	// machine's claude.json, both of which the member itself can write.
	memberScreenIDMax    = 64
	memberScreenLimitMax = 32
	claudeOrgNameMax     = 64
	claudeOrgUUIDMax     = 64
)

type storedMemberScreen struct {
	MemberID string
	State    string
	Limit    string
	ResetsAt *float64
	// Since is when this machine first reported the member in this state.
	Since float64
	// Missed counts the heartbeats in a row since one last showed it; above zero
	// it only holds the episode open and shows nothing.
	Missed int
}

type claudeOrg struct {
	UUID string
	Name string
}

func (o claudeOrg) label() string {
	if o.Name != "" {
		return o.Name
	}
	return o.UUID
}

func parseMemberScreens(in *[]MemberScreenReportDTO) ([]storedMemberScreen, string) {
	if in == nil {
		return nil, ""
	}
	if len(*in) > 500 {
		return nil, "member_screens must have at most 500 entries"
	}
	out := make([]storedMemberScreen, 0, len(*in))
	for _, e := range *in {
		id := strings.TrimSpace(e.MemberId)
		if id == "" {
			return nil, "member_screens[].member_id must not be blank"
		}
		if len(id) > memberScreenIDMax || hasInvisibleNameRune(id) {
			return nil, "member_screens[].member_id must be a member id (at most " + strconv.Itoa(memberScreenIDMax) + " bytes, no control characters)"
		}
		if !e.State.Valid() {
			return nil, "member_screens[].state must be 'usage_limit_waiting', 'account_dialog_continued', 'account_dialog_stuck', " +
				"'org_change_restarted' or 'org_change_restart_stuck'"
		}
		out = append(out, storedMemberScreen{
			MemberID: id,
			State:    string(e.State),
			Limit:    screenText(derefOr(e.Limit, ""), memberScreenLimitMax),
			ResetsAt: copyFloat(e.ResetsAt),
		})
	}
	return out, ""
}

// screenText drops invisible and control runes, collapses whitespace and
// clips to max runes.
func screenText(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case unicode.IsSpace(r):
			b.WriteRune(' ')
		case !unicode.In(r, invisibleNameCategories...):
			b.WriteRune(r)
		}
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if utf8.RuneCountInString(out) > max {
		out = string([]rune(out)[:max])
	}
	return out
}

func memberScreensOf(entry map[string]any) []storedMemberScreen {
	screens, _ := entry[memberScreensKey].([]storedMemberScreen)
	return screens
}

func claudeProbeOf(claude map[string]any) map[string]any {
	probe := map[string]any{}
	for k, v := range claude {
		if k != "org_uuid" && k != "org_name" {
			probe[k] = v
		}
	}
	return probe
}

// claudeOrgOfReport answers no org when the uuid is not uuid-shaped: it is
// what a change is judged on, and a member can write the file it comes from.
func claudeOrgOfReport(claude map[string]any) claudeOrg {
	uuid, _ := claude["org_uuid"].(string)
	name, _ := claude["org_name"].(string)
	uuid = strings.TrimSpace(uuid)
	if len(uuid) > claudeOrgUUIDMax || strings.IndexFunc(uuid, notUUIDRune) >= 0 {
		return claudeOrg{}
	}
	return claudeOrg{UUID: uuid, Name: screenText(name, claudeOrgNameMax)}
}

func notUUIDRune(r rune) bool {
	return !(r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z')
}

type screenNotice struct {
	state    string
	screen   storedMemberScreen
	orgFrom  claudeOrg
	orgTo    claudeOrg
	isOrgHop bool
	// For an org hop: the members the warden restarted to continue under orgTo,
	// and the ones still waiting out a usage limit (it could not restart them,
	// or did not try).
	restarted, stillWaiting []string
}

type screenApplied struct {
	notices []screenNotice
	// warningsMayMove: a usage-limit wait was or is on this machine's report.
	warningsMayMove bool
}

// applyMachineScreens folds one machine heartbeat into its telemetry entry
// and answers the notices it starts. A notice goes out when a state appears
// for a member that no open episode on this machine holds. An episode ends once
// memberScreenEpisodeGraceBeats heartbeats in a row leave it out, or at once
// when it is a wait whose reset time has passed.
func applyMachineScreens(entry map[string]any, sent bool, screens []storedMemberScreen, org claudeOrg, now float64) screenApplied {
	var out screenApplied
	var restarted, restartFailed []string
	if sent {
		key := func(sc storedMemberScreen) string { return sc.MemberID + "\x00" + sc.State }
		prev := map[string]storedMemberScreen{}
		var order []string
		for _, p := range memberScreensOf(entry) {
			prev[key(p)] = p
			order = append(order, key(p))
			if p.State == screenStateWaiting {
				out.warningsMayMove = true
			}
		}
		next := make([]storedMemberScreen, 0, len(screens))
		reported := map[string]bool{}
		for _, sc := range screens {
			if reported[key(sc)] {
				continue
			}
			reported[key(sc)] = true
			if p, had := prev[key(sc)]; had {
				sc.Since = p.Since
			} else {
				sc.Since = now
				switch sc.State {
				case screenStateRestarted:
					restarted = append(restarted, sc.MemberID)
				case screenStateRestartNo:
					restartFailed = append(restartFailed, sc.MemberID)
				default:
					out.notices = append(out.notices, screenNotice{state: sc.State, screen: sc})
				}
			}
			if sc.State == screenStateWaiting {
				out.warningsMayMove = true
			}
			next = append(next, sc)
		}
		for _, k := range order {
			p := prev[k]
			if reported[k] || p.Missed+1 >= memberScreenEpisodeGraceBeats {
				continue
			}
			if p.State == screenStateWaiting && p.ResetsAt != nil && now >= *p.ResetsAt {
				continue
			}
			p.Missed++
			next = append(next, p)
		}
		entry[memberScreensKey] = next
		entry[memberScreensTSKey] = now
	}
	prevOrg, _ := entry[claudeOrgKey].(claudeOrg)
	if org.UUID != "" {
		entry[claudeOrgKey] = org
	}
	hopped := org.UUID != "" && prevOrg.UUID != "" && prevOrg.UUID != org.UUID
	// A restart arriving without a hop is one whose change this server did not
	// see (it restarted in between): it still gets its notice, without the old org.
	if hopped || len(restarted)+len(restartFailed) > 0 {
		hop := screenNotice{isOrgHop: true, orgTo: org, restarted: restarted}
		if hopped {
			hop.orgFrom = prevOrg
		}
		if hop.orgTo.UUID == "" {
			hop.orgTo = prevOrg
		}
		hop.stillWaiting = stillWaitingAfterHop(memberScreensOf(entry), restarted, restartFailed)
		out.notices = append(out.notices, hop)
	}
	return out
}

func stillWaitingAfterHop(screens []storedMemberScreen, restarted, failed []string) []string {
	out := append([]string{}, failed...)
	for _, sc := range screens {
		if sc.State == screenStateWaiting && sc.Missed == 0 &&
			!slices.Contains(restarted, sc.MemberID) && !slices.Contains(out, sc.MemberID) {
			out = append(out, sc.MemberID)
		}
	}
	return out
}

// screenReportedByHost: a warden speaks only for the panes it hosts, so a
// report counts only for a member on the roster whose session last connected
// from that machine. The card warning and the Owner notice both ask this.
func screenReportedByHost(m *Member, machineID string) bool {
	return m != nil && m.LastMachineID != "" && m.LastMachineID == machineID
}

// usageLimitWaitsOf answers each member a fresh machine report shows waiting
// out a usage limit.
func usageLimitWaitsOf(members []Member, tele map[string]map[string]any, now float64) map[string]storedMemberScreen {
	byID := map[string]*Member{}
	for i := range members {
		byID[members[i].ID] = &members[i]
	}
	out := map[string]storedMemberScreen{}
	for machineID, entry := range tele {
		screens := memberScreensOf(entry)
		if len(screens) == 0 {
			continue
		}
		if ts, _ := entry[memberScreensTSKey].(float64); now-ts > memberScreensFreshSecs {
			continue
		}
		for _, sc := range screens {
			if sc.State != screenStateWaiting || sc.Missed > 0 {
				continue
			}
			if sc.ResetsAt != nil && now >= *sc.ResetsAt {
				continue
			}
			if !screenReportedByHost(byID[sc.MemberID], machineID) {
				continue
			}
			out[sc.MemberID] = sc
		}
	}
	return out
}

func usageLimitWaitWarning(sc storedMemberScreen, runtime string) modelCallWarningDTO {
	return modelCallWarningDTO{
		Code:     usageLimitWaitingCode,
		Kind:     string(ModelCallFailureDTOKindRateLimit),
		ResetsAt: copyFloat(sc.ResetsAt),
		Runtime:  runtime,
		SinceTs:  sc.Since,
	}
}

// deliverScreenNotices tells the Owner the way every other server-originated
// notice does: a system message to the assistant, who relays it.
func (s *apiServer) deliverScreenNotices(machineID string, notices []screenNotice) {
	if len(notices) == 0 {
		return
	}
	lang := s.displayLanguageSnapshot()
	for _, n := range notices {
		text, err := s.screenNoticeText(machineID, n, lang)
		if err != nil {
			fmt.Fprintf(os.Stderr, "[monitoring] screen notice for %s not sent: %v\n", machineID, err)
			continue
		}
		if text == "" {
			continue
		}
		s.relayNoticeToOwner(text, lang, map[string]any{"screen_notice": map[string]any{
			"machine_id": machineID, "member_id": n.screen.MemberID, "state": n.state, "org_change": n.isOrgHop,
		}})
	}
}

func (s *apiServer) screenNoticeText(machineID string, n screenNotice, lang string) (string, error) {
	if n.isOrgHop {
		members, err := s.dal.ListMembers()
		if err != nil {
			return "", err
		}
		aliases, err := s.dal.MachineDisplayNames()
		if err != nil {
			return "", err
		}
		named := map[string]bool{}
		names := func(ids []string) []string {
			out := []string{}
			for _, id := range ids {
				for i := range members {
					if members[i].ID == id && screenReportedByHost(&members[i], machineID) {
						named[id] = true
						out = append(out, memberDisplayName(members[i]))
					}
				}
			}
			return out
		}
		hop := orgHop{from: n.orgFrom.label(), to: n.orgTo.label(), restarted: names(n.restarted), waiting: names(n.stillWaiting)}
		for _, m := range members {
			// The warden's own row is online too but never names itself as its host.
			if m.ID != machineID && !named[m.ID] && m.RosterStatus == RosterStatusActive &&
				m.LastMachineID == machineID && s.hub.IsOnline(m.ID) && memberRunsClaude(m) {
				hop.others++
			}
		}
		hop.machine = newMachineDirectory(members, aliases).name(machineID)
		return orgChangeNoticeText(hop, lang), nil
	}
	m, err := s.dal.GetMember(n.screen.MemberID)
	if err != nil {
		return "", err
	}
	if !screenReportedByHost(m, machineID) {
		return "", nil
	}
	name := memberDisplayName(*m)
	switch n.state {
	case screenStateWaiting:
		return usageLimitNoticeText(name, n.screen, lang, time.Local), nil
	case screenStateContinued:
		return accountDialogContinuedNoticeText(name, lang), nil
	case screenStateStuck:
		return accountDialogStuckNoticeText(name, lang), nil
	}
	return "", nil
}

func memberDisplayName(m Member) string {
	// An outsource worker's row carries its codename instead of a name.
	for _, candidate := range []string{m.Name, m.Codename} {
		if candidate != "" {
			return candidate
		}
	}
	return m.ID
}

func memberRunsClaude(m Member) bool {
	if ValidRuntime(m.ActualRuntime) {
		return m.ActualRuntime == "claude"
	}
	return NormalizeRuntime(m.Runtime) == "claude"
}

// usageLimitLabel names the limit from a closed set; the screen's own word
// never reaches the notice.
func usageLimitLabel(limit, lang string) string {
	l := strings.ToLower(limit)
	zh := lang == "zh"
	switch {
	case strings.Contains(l, "week"):
		if zh {
			return "每週額度"
		}
		return "weekly limit"
	case strings.Contains(l, "session"), strings.Contains(l, "hour"), strings.Contains(l, "5h"):
		if zh {
			return "5 小時額度"
		}
		return "5-hour limit"
	}
	if zh {
		return "用量上限"
	}
	return "usage limit"
}

// usageLimitNoticeText states the reset time only as the warden parsed it.
// The screen's own text never goes in: a member can print anything on its own
// screen, and this goes to the assistant.
func usageLimitNoticeText(name string, sc storedMemberScreen, lang string, loc *time.Location) string {
	label := usageLimitLabel(sc.Limit, lang)
	if lang == "zh" {
		when := "畫面沒有寫明恢復時間，"
		if sc.ResetsAt != nil {
			t := time.Unix(int64(*sc.ResetsAt), 0).In(loc)
			when = "預計 " + strconv.Itoa(int(t.Month())) + " 月 " + strconv.Itoa(t.Day()) + " 日 " + t.Format("15:04") + " 恢復，"
		}
		return name + " 的 Claude 額度用完（" + label + "），" + when +
			"恢復後會自動接著工作；在那之前不會處理新訊息。要換帳號或改用付費額度，請自行處理。"
	}
	when := "The screen did not state when it comes back; the member will carry on by itself once it does"
	if sc.ResetsAt != nil {
		when = "It should come back at " + time.Unix(int64(*sc.ResetsAt), 0).In(loc).Format("Jan 2 15:04") +
			", and the member will carry on by itself then"
	}
	return name + "'s Claude usage has run out (" + label + "). " + when +
		"; until then it will not handle new messages. To switch accounts or use paid usage credits, please do that yourself."
}

type orgHop struct {
	machine, from, to  string
	restarted, waiting []string
	// others: the machine's online Claude members not named above.
	others int
}

// orgChangeNoticeText: a member waiting out a usage limit keeps the org it
// started under until its retry, so the notice names the ones the warden
// restarted and the ones still waiting; only the rest move on their next
// request.
func orgChangeNoticeText(h orgHop, lang string) string {
	n := strconv.Itoa(h.others)
	to := h.to
	if lang == "zh" {
		if to == "" {
			to = "新的"
		}
		out := h.machine + " 的 Claude 登入從「" + h.from + "」換到「" + to + "」組織。"
		if h.from == "" {
			out = h.machine + " 的 Claude 登入換到「" + to + "」組織。"
		}
		if len(h.restarted) > 0 {
			out += strings.Join(h.restarted, "、") + " 原本在等用量上限，已重新啟動，改以 " + to +
				" 組織繼續；重新啟動的成員會開新的對話，做到一半的那一輪不會接續，但排隊中的訊息會處理。"
		}
		if len(h.waiting) > 0 {
			out += strings.Join(h.waiting, "、") + " 還在等用量上限、沒有重新啟動，會等到額度恢復；要它現在改用 " + to +
				" 組織，請在它的畫面按 Esc 再輸入 /exit，它會以 " + to + " 組織重新啟動。"
		}
		other := "這台機器上的 "
		if len(h.restarted)+len(h.waiting) > 0 {
			other = "這台機器上其他 "
		}
		return out + other + n + " 位成員會以 " + to + " 組織繼續工作，之後的對話紀錄改用 " + to + " 組織送出。"
	}
	if to == "" {
		to = "the new organization"
	}
	out := "The Claude login on " + h.machine + " changed from the \"" + h.from + "\" organization to \"" + to + "\"."
	if h.from == "" {
		out = "The Claude login on " + h.machine + " changed to the \"" + to + "\" organization."
	}
	if len(h.restarted) > 0 {
		out += " Restarted to continue under " + to + ", as they were waiting for a usage limit: " + strings.Join(h.restarted, ", ") +
			". A restarted member starts a new session: the turn it was in the middle of is not resumed, but it picks up its queued messages."
	}
	if len(h.waiting) > 0 {
		out += " Still waiting for a usage limit and not restarted: " + strings.Join(h.waiting, ", ") +
			". Each keeps waiting until its limit resets; to move one to " + to + " now, press Esc and then type /exit in its terminal, and it is started again under " + to + "."
	}
	other := " The "
	if len(h.restarted)+len(h.waiting) > 0 {
		other = " The other "
	}
	return out + other + n + " member(s) on this machine will keep working under " + to + ", and their conversations are sent under " + to + " from now on."
}

func accountDialogContinuedNoticeText(name, lang string) string {
	if lang == "zh" {
		return name + " 跳出了「另一個帳號」選擇畫面：關閉畫面的開關沒有生效，已替成員選擇以新組織繼續。"
	}
	return name + " was shown the \"another account\" picker: the setting that turns it off did not take effect, " +
		"so it was answered for the member with \"continue in the new organization\"."
}

func accountDialogStuckNoticeText(name, lang string) string {
	if lang == "zh" {
		return name + " 停在「另一個帳號」選擇畫面，站台沒辦法安全地替成員選擇，請到該成員的畫面手動處理。"
	}
	return name + " is stopped on the \"another account\" picker, and the station could not safely choose for the member; " +
		"please answer it by hand in that member's terminal."
}

// relayNoticeToOwner is the release announcement's and the auth alert's path
// to the Owner: a system message to the assistant, who passes it on.
func (s *apiServer) relayNoticeToOwner(notice, lang string, meta map[string]any) {
	recipient, err := s.resolveChatRecipient(seedMiraID)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[monitoring] no assistant (%s) to relay a notice to the Owner: %v\n", seedMiraID, err)
		return
	}
	msg := ChatMessage{
		ID:        "c-" + newHexID(12),
		Sender:    wireSystemSender,
		Recipient: recipient,
		Body:      ownerRelayBody(notice, lang),
		TS:        nowSecs(),
		Meta:      meta,
	}
	if err := s.dal.PutChat(msg); err != nil {
		fmt.Fprintf(os.Stderr, "[monitoring] notice to %s not stored (the Owner will NOT be told): %v\n", recipient, err)
		return
	}
	s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+msg.ID,
		map[string]any{"id": msg.ID, "from": msg.Sender, "to": msg.Recipient},
		audienceMembers(msg.Sender, msg.Recipient), triggerServer)
}

func ownerRelayBody(notice, lang string) string {
	language := "English"
	if lang == "zh" {
		language = "Traditional Chinese (Taiwan)"
	}
	return "[OffiCraft system notice]\n\n" +
		"Please tell the Owner the notice below, keeping its meaning, in the Owner's preferred language (" + language + "). " +
		"Relay only: do not act on it for the Owner.\n\n" + notice
}
