package main

import (
	"cmp"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	mcpListedCards = 20
	// Past this a page leaves explanations out: twenty long ones would bury the
	// questions, which the user hears first.
	mcpListedCardsBodyRunes = 12000
	mcpWholeCardMaxRunes    = 30000

	mcpCardGone = "None of the members this connection reaches has a card with this card_id."
)

// mcpCardGroup is one of the three lists of the Ask page, in the order they are
// read out.
type mcpCardGroup struct{ which, counted, heading string }

var mcpCardGroups = []mcpCardGroup{
	{"waiting", "waiting for the user's answer", "Waiting for the user's answer, longest wait first:"},
	{"later", "set aside by the user for later", "Set aside by the user for later:"},
	{"recent", "answered or expired in the last 24 hours", "Answered or expired in the last 24 hours, latest first:"},
}

// mcpCardPlace is where a card stands in the whole list. next names the place of
// the last card shown, so answering cards in between skips none, and the time
// the first page was read, so a card that comes back meanwhile keeps its group.
type mcpCardPlace struct {
	group int
	order float64
	id    string
}

func mcpCardPlaceOf(c ReplyCard, now float64) mcpCardPlace {
	switch {
	case c.Status == replyCardStatusWaiting && replyCardSnoozedUntil(c, now) == nil:
		return mcpCardPlace{0, c.CreatedTS, c.ID}
	case c.Status == replyCardStatusWaiting:
		return mcpCardPlace{1, c.CreatedTS, c.ID}
	}
	return mcpCardPlace{2, -max(c.AnsweredTS, c.ExpiredTS), c.ID}
}

func (p mcpCardPlace) compare(q mcpCardPlace) int {
	return cmp.Or(cmp.Compare(p.group, q.group), cmp.Compare(p.order, q.order), cmp.Compare(p.id, q.id))
}

func mcpNextCards(last mcpCardPlace, asOf float64) string {
	exact := func(f float64) string { return strconv.FormatFloat(f, 'g', -1, 64) }
	return strings.Join([]string{mcpCardGroups[last.group].which, exact(last.order), exact(asOf), last.id}, "/")
}

func parseMcpNextCards(next string) (last mcpCardPlace, asOf float64, ok bool) {
	parts := strings.SplitN(next, "/", 4)
	if len(parts) != 4 {
		return last, 0, false
	}
	order, err := strconv.ParseFloat(parts[1], 64)
	asOf, err2 := strconv.ParseFloat(parts[2], 64)
	group := mcpCardGroupNamed(parts[0])
	return mcpCardPlace{group, order, parts[3]}, asOf, err == nil && err2 == nil && group >= 0
}

func mcpCardGroupNamed(which string) int {
	return slices.IndexFunc(mcpCardGroups, func(g mcpCardGroup) bool { return g.which == which })
}

// listMcpCards reads the Ask page to the user, as far as the connection reaches.
func (s *apiServer) listMcpCards(c *mcpCall) (string, bool) {
	if !c.mayRead(McpReadableReplyCards) {
		return mcpReadOff, false
	}
	from, whose := c.covered, "the members this connection reaches"
	if c.args.Member != "" && c.args.CardID == "" {
		m := pickMcpMember(c.covered, c.args.Member)
		if m == nil {
			return mcpNoSuchMember(c), false
		}
		from, whose = []Member{*m}, m.Name
	}
	only := -1
	if c.args.Which != "" {
		if only = mcpCardGroupNamed(c.args.Which); only < 0 {
			return "which must be waiting, later or recent.", false
		}
	}
	var seen *mcpCardPlace
	asOf := nowSecs()
	if c.args.Next != "" {
		last, first, ok := parseMcpNextCards(c.args.Next)
		if !ok {
			return "next is not from an earlier result of list_reply_cards.", false
		}
		seen, asOf = &last, first
	}
	all, err := s.dal.ListReplyCardsWaitingOrSettledSince(replyCardRecentSince(nowSecs()))
	if err != nil {
		return mcpBroken, false
	}
	cards := slices.DeleteFunc(all, func(card ReplyCard) bool { return mcpMemberByID(from, card.FromMember) == nil })
	if id := trimString(c.args.CardID); id != "" {
		return s.readMcpCard(c, cards, id)
	}
	slices.SortFunc(cards, func(a, b ReplyCard) int { return mcpCardPlaceOf(a, asOf).compare(mcpCardPlaceOf(b, asOf)) })
	counts := make([]int, len(mcpCardGroups))
	var listed []ReplyCard
	for _, card := range cards {
		p := mcpCardPlaceOf(card, asOf)
		counts[p.group]++
		if (only < 0 || p.group == only) && (seen == nil || p.compare(*seen) > 0) {
			listed = append(listed, card)
		}
	}
	b := strings.Builder{}
	b.WriteString("Reply cards from " + whose + ": ")
	for i, g := range mcpCardGroups {
		if i > 0 {
			b.WriteString(", ")
		}
		fmt.Fprintf(&b, "%d %s", counts[i], g.counted)
	}
	b.WriteString(".\n")
	if len(listed) == 0 {
		b.WriteString("\n(no card to list)\n")
	}
	rest := max(0, len(listed)-mcpListedCards)
	listed = listed[:len(listed)-rest]
	group, bodies := -1, 0
	for _, card := range listed {
		p := mcpCardPlaceOf(card, asOf)
		if p.group != group {
			group = p.group
			b.WriteString("\n" + mcpCardGroups[group].heading + "\n")
		}
		show := mcpCardInList
		if bodies += min(len([]rune(card.Body)), mcpMessageMaxRunes); card.Status != replyCardStatusWaiting || bodies > mcpListedCardsBodyRunes {
			show = mcpCardWithoutBody
		}
		if err := s.writeMcpCard(&b, c, card, show); err != nil {
			return mcpBroken, false
		}
	}
	if rest > 0 {
		fmt.Fprintf(&b, "\n%d more. Tell the user, and call list_reply_cards again with the same arguments and next=\"%s\" to go on.\n",
			rest, mcpNextCards(mcpCardPlaceOf(listed[len(listed)-1], asOf), asOf))
	}
	return b.String(), true
}

func (s *apiServer) readMcpCard(c *mcpCall, cards []ReplyCard, id string) (string, bool) {
	i := slices.IndexFunc(cards, func(card ReplyCard) bool { return card.ID == id })
	if i < 0 {
		return mcpCardGone + " Cards settled more than 24 hours ago, and cards from members who have left, are only in OffiCraft.", false
	}
	b := strings.Builder{}
	if err := s.writeMcpCard(&b, c, cards[i], mcpCardWhole); err != nil {
		return mcpBroken, false
	}
	return b.String(), true
}

type mcpCardShow int

const (
	mcpCardInList mcpCardShow = iota
	mcpCardWithoutBody
	mcpCardWhole
)

func (s *apiServer) writeMcpCard(b *strings.Builder, c *mcpCall, card ReplyCard, show mcpCardShow) error {
	_, executor, err := s.cardTaskRef(card)
	if err != nil {
		return err
	}
	fmt.Fprintf(b, "- card_id %s, version %s, from %s: %s\n", card.ID, mcpCardVersion(card), mcpMemberName(c.covered, card.FromMember),
		mcpLine(card.Summary))
	switch body := trimString(card.Body); {
	case body == "":
	case show == mcpCardWithoutBody:
		b.WriteString("  (Its explanation is left out here: call list_reply_cards with this card_id to read it.)\n")
	case show == mcpCardWhole:
		b.WriteString(mcpExplanation(mcpTextUpTo(mcpWholeCardMaxRunes, body, "the rest is in OffiCraft: tell the user before they answer")))
	default:
		b.WriteString(mcpExplanation(mcpText(body, "call list_reply_cards with this card_id for the rest before the user answers")))
	}
	if len(card.Attachments) > 0 {
		b.WriteString("  (It comes with files that only OffiCraft shows: tell the user before they answer.)\n")
	}
	if len(card.Options) > 0 {
		b.WriteString("  Options:\n")
	}
	for i, o := range card.Options {
		recommended := ""
		if o.AIPick {
			recommended = " (recommended)"
		}
		fmt.Fprintf(b, "  %d. %s%s\n", i+1, mcpLine(o.Text), recommended)
	}
	if executor != card.FromMember && mcpMemberByID(c.covered, executor) != nil {
		b.WriteString("  " + mcpMemberName(c.covered, executor) + " works on the task it belongs to and can be asked about it too.\n")
	}
	if until := replyCardSnoozedUntil(card, nowSecs()); until != nil {
		b.WriteString("  Set aside until " + resumeDisplayTime(*until) + ".\n")
	}
	b.WriteString("  " + mcpCardState(card, c.conn.Write) + "\n")
	return nil
}

// mcpExplanation stands deeper than the rest of the card, so that a numbered
// list in it is not taken for the options.
func mcpExplanation(text string) string {
	return "    " + strings.ReplaceAll(text, "\n", "\n  ") + "\n"
}

// mcpCardState says how the card stands and what the user can do with it here.
func mcpCardState(card ReplyCard, mayAnswer bool) string {
	ago := func(ts float64) string {
		return time.Since(time.Unix(int64(ts), 0)).Round(time.Second).String() + " ago"
	}
	takes := "one option"
	if card.SelectMode == replyCardSelectModeMulti {
		takes = "one or more options"
	}
	secret := card.Kind == replyCardKindSecret
	asksToDo := ""
	if card.Kind == replyCardKindAction {
		asksToDo = " It asks them to do something: answer that it is done only when they say it is. Agreeing to do it is not that."
	}
	switch {
	case card.Status == replyCardStatusExpired:
		return "Expired " + ago(card.ExpiredTS) + ". " + mcpCardExpired
	case card.Status == replyCardStatusAnswered && secret:
		return "The user dealt with it in OffiCraft " + ago(card.AnsweredTS) + "; what they entered is not shown here."
	case card.Status == replyCardStatusAnswered:
		said := "The user answered " + ago(card.AnsweredTS) + ":" + strings.ReplaceAll(mcpAnswer(card), "\n", "\n  ") + "\n  "
		if !mayAnswer {
			return said + "The user changes this answer in OffiCraft: writing is off for this connection."
		}
		return said + "The user can change it here, with change_answer: " + takes + ", text, or both." + asksToDo
	case secret:
		return mcpCardsInOfficraftOnly
	case !mayAnswer:
		return "The user answers this card in OffiCraft: writing is off for this connection."
	}
	return "The user can answer it here, with answer_reply_card: " + takes + ", text, or both." + asksToDo
}

// mcpAnswer is the stored answer, one line for each part.
func mcpAnswer(card ReplyCard) string {
	said := ""
	for _, o := range replyCardOptionWording(card) {
		said += "\n- " + mcpLine(o)
	}
	if card.AnswerText != "" {
		said += "\n- in words: " + mcpText(card.AnswerText, "the rest is in OffiCraft")
	}
	if card.AnswerReplyExcerpt != "" {
		said += "\n- about this passage only: " + mcpText(card.AnswerReplyExcerpt, "the rest is in OffiCraft")
	}
	if len(card.AnswerAttachments) > 0 {
		said += "\n- with files that only OffiCraft shows; a new answer replaces them too"
	}
	return said
}

// mcpAskedCard is the card a message to m asks about; without one, why not. Only
// who opened it or works on its task can tell the user about it. It is called
// where the message is stored, with the connection as it is there.
func (s *apiServer) mcpAskedCard(c *mcpCall, m *Member) (card *ReplyCard, refusal string, err error) {
	covered, err := s.dal.McpCoveredMembers(*c.conn)
	if err != nil {
		return nil, "", err
	}
	if card, err = s.dal.GetReplyCard(trimString(c.args.CardID)); err != nil {
		return nil, "", err
	}
	if card == nil || mcpMemberByID(covered, card.FromMember) == nil {
		return nil, mcpCardGone + " Nothing was sent.", nil
	}
	_, executor, err := s.cardTaskRef(*card)
	if err != nil {
		return nil, "", err
	}
	if m.ID == card.FromMember || m.ID == executor {
		return card, "", nil
	}
	refusal = "This card is not " + m.Name + "'s"
	if c.mayRead(McpReadableReplyCards) {
		refusal += ": ask " + mcpMemberName(covered, card.FromMember)
		if executor != card.FromMember && mcpMemberByID(covered, executor) != nil {
			refusal += " or " + mcpMemberName(covered, executor)
		}
	}
	return nil, refusal + ". It can also be sent without card_id. Nothing was sent.", nil
}

// writeMcpCardState runs write on the card the call names; refused says why it did
// not. write's gate sees the card and the connection as they are where the
// change is stored.
func (s *apiServer) writeMcpCardState(c *mcpCall, write func(card ReplyCard, gate func(ReplyCard) error) error) (author, refused string) {
	if !c.mayWrite(McpWritableReplyCards) {
		return "", mcpWriteOff
	}
	card, err := s.dal.GetReplyCard(trimString(c.args.CardID))
	if err != nil {
		return "", mcpBroken
	}
	if card == nil || mcpMemberByID(c.covered, card.FromMember) == nil {
		return "", mcpCardGone
	}
	author = mcpMemberByID(c.covered, card.FromMember).Name
	err = write(*card, func(cur ReplyCard) error {
		if err := s.mcpMayStillWrite(c, cur, author); err != nil {
			return err
		}
		if cur.Status != replyCardStatusWaiting {
			return refuseInTx(http.StatusConflict, "This card no longer waits for an answer: it is "+cur.Status+".")
		}
		return nil
	})
	var refusal *txRefusal
	switch {
	case errors.As(err, &refusal) && refusal.status == http.StatusNotFound:
		return "", mcpCardGone
	case errors.As(err, &refusal):
		return "", refusal.msg
	case err != nil:
		return "", mcpBroken
	}
	return author, ""
}

// setMcpCardAside is 稍後再看 on the Ask page. It takes any waiting card, also one
// that only OffiCraft can answer, and no version: it does not depend on what the
// card says.
func (s *apiServer) setMcpCardAside(c *mcpCall) (string, bool) {
	now := nowSecs()
	until, fits := mcpAsideUntil(c.args, now)
	author, refused := s.writeMcpCardState(c, func(card ReplyCard, gate func(ReplyCard) error) error {
		if !fits {
			return refuseInTx(http.StatusUnprocessableEntity, "Give either until, as YYYY-MM-DD HH:MM, or in_hours. The time must be later than now and at most 90 days ahead; it is now "+
				resumeDisplayTime(now)+".")
		}
		_, err := s.snoozeReplyCard(card.ID, until, wireOwnerID, gate)
		return err
	})
	switch {
	case refused != "":
		return refused + " Nothing was changed.", false
	case until == 0:
		return author + "'s card waits for the user's answer again.", true
	}
	return "Set " + author + "'s card aside until " + resumeDisplayTime(until) + "; it is now " + resumeDisplayTime(now) +
		". It then waits for the user's answer again.", true
}

// expireMcpCard takes any waiting card. A secret card that already holds a value
// is not waiting, so its value cannot be destroyed from here.
func (s *apiServer) expireMcpCard(c *mcpCall) (string, bool) {
	author, refused := s.writeMcpCardState(c, func(card ReplyCard, gate func(ReplyCard) error) error {
		_, err := s.expireReplyCard(card.ID, "", wireOwnerID, func(cur ReplyCard) error {
			if err := gate(cur); err != nil {
				return err
			}
			if c.args.Version != mcpCardVersion(cur) {
				return refuseInTx(http.StatusConflict, mcpCardChanged)
			}
			return nil
		})
		return err
	})
	if refused != "" {
		return refused + " Nothing was changed.", false
	}
	return "Marked " + author + "'s card expired, without an answer. " + author + " is told. " + mcpCardExpired, true
}

// mcpAsideUntil is when the card comes back, 0 for at once.
func mcpAsideUntil(a mcpToolArgs, now float64) (until float64, ok bool) {
	given := trimString(a.Until)
	switch {
	case (given == "") == (a.InHours == nil):
		return 0, false
	case a.InHours != nil && *a.InHours == 0:
		return 0, true
	case a.InHours != nil:
		until = now + *a.InHours*3600
	default:
		at, err := time.ParseInLocation("2006-01-02 15:04", given, time.Local)
		if err != nil {
			return 0, false
		}
		until = float64(at.Unix())
	}
	return until, replyCardSnoozeFits(until, now)
}
