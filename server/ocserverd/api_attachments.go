package main

// api_attachments.go — where files appear, deleting them there, restoring them,
// and the mark every screen shows on a deleted one. The rows are in
// attachment_delete.go.

import (
	"fmt"
	"log"
	"maps"
	"net/http"
	"slices"
	"strings"
)

const (
	attachmentActionIDsMaxCount = 100

	attachmentVersionCurrent = "current"
	attachmentVersionEarlier = "earlier"

	chatFilesChangedInKey = "files_changed_in"
)

func attachmentDeletionDTOOf(deletions map[string]AttachmentDeletion, id string, now float64) *attachmentDeletionDTO {
	a, deleted := deletions[id]
	if !deleted {
		return nil
	}
	return &attachmentDeletionDTO{TS: a.DeletedTS, By: a.DeletedBy, RestorableUntil: a.restorableUntil(now)}
}

func markDeleted(atts []chatAttachmentDTO, deletions map[string]AttachmentDeletion, now float64) {
	for i := range atts {
		atts[i].Deleted = attachmentDeletionDTOOf(deletions, atts[i].ID, now)
	}
}

// markDeletedIn looks all of them up at once.
func (s *apiServer) markDeletedIn(lists ...[]chatAttachmentDTO) error {
	var ids []string
	for _, atts := range lists {
		for _, a := range atts {
			ids = append(ids, a.ID)
		}
	}
	deletions, err := s.dal.AttachmentDeletions(ids)
	if err != nil {
		return err
	}
	now := nowSecs()
	for _, atts := range lists {
		markDeleted(atts, deletions, now)
	}
	return nil
}

func (s *apiServer) markDeletedInChat(messages []chatMessageDTO) error {
	lists := make([][]chatAttachmentDTO, len(messages))
	for i, m := range messages {
		lists[i] = m.Attachments
	}
	return s.markDeletedIn(lists...)
}

func attachmentIDsOfMessages(messages []ChatMessage) []string {
	var ids []string
	for _, m := range messages {
		ids = append(ids, AttachmentRefIDs(m.Meta)...)
	}
	return ids
}

// artifactBlobs answers a reader for the blobs of a list of artifacts. A deleted
// one has the name and type of its record, and no bytes.
func (s *apiServer) artifactBlobs(ids []string) (func(id string) (*ChatAttachment, *attachmentDeletionDTO, error), error) {
	deletions, err := s.dal.AttachmentDeletions(ids)
	if err != nil {
		return nil, err
	}
	now := nowSecs()
	return func(id string) (*ChatAttachment, *attachmentDeletionDTO, error) {
		if a, deleted := deletions[id]; deleted {
			return &ChatAttachment{ID: id, Mime: a.Mime, Filename: a.Filename},
				attachmentDeletionDTOOf(deletions, id, now), nil
		}
		if id == "" {
			return nil, nil, nil
		}
		att, err := s.dal.listedArtifactBlob(id)
		return att, nil, err
	}, nil
}

// attachmentGoneText says that a file which could not be read was deleted;
// otherwise it answers what the caller would have said.
func (s *apiServer) attachmentGoneText(id, otherwise string) string {
	if deletions, err := s.dal.AttachmentDeletions([]string{id}); err == nil && len(deletions) > 0 {
		return attachmentDeletedText(id)
	}
	return otherwise
}

func attachmentActionIDs(w http.ResponseWriter, r *http.Request) ([]string, bool) {
	var body AttachmentIdsDTO
	if !decodeJSONBodyRequired(w, r, &body, "ids") {
		return nil, false
	}
	ids := []string{}
	for _, id := range body.Ids {
		if id = strings.TrimSpace(id); !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "ids must name at least one attachment")
		return nil, false
	}
	if len(ids) > attachmentActionIDsMaxCount {
		writeError(w, http.StatusUnprocessableEntity,
			fmt.Sprintf("ids may name at most %d attachments, got %d", attachmentActionIDsMaxCount, len(ids)))
		return nil, false
	}
	return ids, true
}

// attachmentHolders are the rows that a set of blobRefs names.
type attachmentHolders struct {
	messages map[string]ChatMessage
	cards    map[string]ReplyCard
	// tasks is keyed by artifact id.
	tasks map[string]TaskListRow
}

func (s *apiServer) attachmentHoldersOf(refs []blobRef) (attachmentHolders, error) {
	held := attachmentHolders{messages: map[string]ChatMessage{}, tasks: map[string]TaskListRow{}}
	idsHeldBy := func(referrers ...blobReferrer) []string {
		var ids []string
		for _, ref := range refs {
			if slices.Contains(referrers, ref.Referrer) {
				ids = append(ids, ref.HolderID)
			}
		}
		slices.Sort(ids)
		return slices.Compact(ids)
	}
	messages, err := s.dal.ListChatByIDs(idsHeldBy(blobInChatMessage))
	if err != nil {
		return held, err
	}
	for _, m := range messages {
		held.messages[m.ID] = m
	}
	if held.cards, err = s.dal.ReplyCardsByID(idsHeldBy(blobInCardQuestion, blobInCardAnswer)); err != nil {
		return held, err
	}
	taskIDs, err := s.dal.TaskIDsOfArtifacts(idsHeldBy(blobInTaskArtifact, blobInArtifactVersion))
	if err != nil {
		return held, err
	}
	var ids []string
	for _, taskID := range taskIDs {
		ids = append(ids, taskID)
	}
	tasks, err := s.dal.TaskRowsByID(ids)
	if err != nil {
		return held, err
	}
	for artifactID, taskID := range taskIDs {
		if t, ok := tasks[taskID]; ok {
			held.tasks[artifactID] = t
		}
	}
	return held, nil
}

func (s *apiServer) HandleListAttachmentUsesApiAttachmentsUsesPost(w http.ResponseWriter, r *http.Request) {
	ids, ok := attachmentActionIDs(w, r)
	if !ok {
		return
	}
	out, err := s.attachmentUses(ids)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, attachmentUsesListDTO{Attachments: out})
}

func (s *apiServer) attachmentUses(ids []string) ([]attachmentUsesDTO, error) {
	if err := s.dal.attachments.unavailable; err != nil {
		return nil, err
	}
	refs, err := blobRefsTo(s.dal.rdb, ids)
	if err != nil {
		return nil, err
	}
	files, err := attachmentFilesOn(s.dal.rdb, s.dal.attachments.r, ids)
	if err != nil {
		return nil, err
	}
	deletions, err := s.dal.AttachmentDeletions(ids)
	if err != nil {
		return nil, err
	}
	var all []blobRef
	for _, of := range refs {
		all = append(all, of...)
	}
	held, err := s.attachmentHoldersOf(all)
	if err != nil {
		return nil, err
	}
	members, err := s.dal.ListMembers()
	if err != nil {
		return nil, err
	}
	memberNames := map[string]string{}
	for _, m := range members {
		memberNames[m.ID] = m.Name
	}
	docs, err := s.dal.ListSharedDocs()
	if err != nil {
		return nil, err
	}
	docNames := map[string]string{}
	for _, doc := range docs {
		docNames[doc.ID] = doc.Name
	}
	now := nowSecs()
	out := make([]attachmentUsesDTO, 0, len(ids))
	for _, id := range ids {
		dto := attachmentUsesDTO{attachmentChangeDTO: attachmentChangeDTO{ID: id}, Deletable: true}
		if a, deleted := deletions[id]; deleted {
			dto.attachmentChangeDTO = attachmentChangeDTOOf(id, a, now)
		} else {
			var file *attachmentFile
			if f, ok := files[id]; ok {
				file = &f
				dto.Mime, dto.Filename = attachmentFacts(f.mime, f.filename)
			}
			if bar := attachmentDeletionBar(id, file, refs[id]); bar != nil {
				dto.Deletable, dto.Reason, dto.ReasonText = false, bar.reason, bar.text
			}
		}
		held.describe(&dto, refs[id], memberNames, docNames)
		out = append(out, dto)
	}
	return out, nil
}

func (held attachmentHolders) describe(dto *attachmentUsesDTO, refs []blobRef, memberNames, docNames map[string]string) {
	dto.Chats, dto.ReplyCards = []attachmentChatUseDTO{}, []attachmentReplyCardUseDTO{}
	dto.Tasks, dto.Collection = []attachmentTaskUseDTO{}, []attachmentCollectionUseDTO{}
	// The message that opened a card carries the card's files again; the card
	// alone is what the reader knows it by.
	openedCard := map[string]bool{}
	for _, ref := range refs {
		if ref.Referrer == blobInCardQuestion {
			openedCard[held.cards[ref.HolderID].ChatMessageID] = true
		}
	}
	for _, ref := range refs {
		switch ref.Referrer {
		case blobInChatMessage:
			if m, ok := held.messages[ref.HolderID]; ok && !openedCard[m.ID] {
				dto.Chats = append(dto.Chats, attachmentChatUseDTO{
					MessageID: m.ID, From: m.Sender, FromName: memberNames[m.Sender],
					To: m.Recipient, ToName: memberNames[m.Recipient], TS: m.TS, MessageDeleted: m.DeletedTS > 0,
				})
			}
		case blobInCardQuestion, blobInCardAnswer:
			side := "question"
			if ref.Referrer == blobInCardAnswer {
				side = "answer"
			}
			if c, ok := held.cards[ref.HolderID]; ok {
				dto.ReplyCards = append(dto.ReplyCards, attachmentReplyCardUseDTO{CardID: c.ID, Summary: c.Summary, Side: side})
			}
		case blobInTaskArtifact, blobInArtifactVersion:
			if t, ok := held.tasks[ref.HolderID]; ok {
				dto.Tasks = append(dto.Tasks, attachmentTaskUseDTO{TaskID: t.ID, Title: t.Title,
					ArtifactID: ref.HolderID, Version: attachmentVersion(ref.Referrer == blobInArtifactVersion)})
			}
		case blobInSharedDoc, blobInSharedDocOlder:
			dto.Collection = append(dto.Collection, attachmentCollectionUseDTO{DocID: ref.HolderID,
				Name: docNames[ref.HolderID], Version: attachmentVersion(ref.Referrer == blobInSharedDocOlder)})
		}
	}
	slices.SortStableFunc(dto.Chats, func(a, b attachmentChatUseDTO) int {
		return newestFirst(a.TS, b.TS, a.MessageID, b.MessageID)
	})
	slices.SortStableFunc(dto.ReplyCards, func(a, b attachmentReplyCardUseDTO) int {
		return newestFirst(held.cards[a.CardID].CreatedTS, held.cards[b.CardID].CreatedTS, a.CardID, b.CardID)
	})
}

func attachmentVersion(earlier bool) string {
	if earlier {
		return attachmentVersionEarlier
	}
	return attachmentVersionCurrent
}

func newestFirst(tsA, tsB float64, idA, idB string) int {
	switch {
	case tsA > tsB:
		return -1
	case tsA < tsB:
		return 1
	}
	return strings.Compare(idA, idB)
}

func attachmentFacts(stored string, name *string) (mime, filename string) {
	filename = strOrEmpty(name)
	return effectiveAttachmentMime(stored, filename), filename
}

func attachmentChangeDTOOf(id string, a AttachmentDeletion, now float64) attachmentChangeDTO {
	mime, filename := attachmentFacts(a.Mime, a.Filename)
	return attachmentChangeDTO{ID: id, Filename: filename, Mime: mime,
		Deleted: attachmentDeletionDTOOf(map[string]AttachmentDeletion{id: a}, id, now)}
}

func (s *apiServer) HandleDeleteAttachmentsApiAttachmentsDeletePost(w http.ResponseWriter, r *http.Request) {
	s.changeAttachments(w, r, func(ids []string) ([]blobRef, error) {
		return s.dal.DeleteAttachments(ids, currentActor(r), nowSecs())
	})
}

func (s *apiServer) HandleRestoreAttachmentsApiAttachmentsRestorePost(w http.ResponseWriter, r *http.Request) {
	s.changeAttachments(w, r, func(ids []string) ([]blobRef, error) {
		return s.dal.RestoreAttachments(ids, nowSecs())
	})
}

func (s *apiServer) changeAttachments(w http.ResponseWriter, r *http.Request, change func(ids []string) ([]blobRef, error)) {
	ids, ok := attachmentActionIDs(w, r)
	if !ok {
		return
	}
	changed, err := change(ids)
	if err != nil {
		writeTxError(w, err)
		return
	}
	s.publishAttachmentHolders(changed, requestTrigger(r))
	deletions, err := s.dal.AttachmentDeletions(ids)
	if err != nil {
		internalError(w, err)
		return
	}
	files, err := attachmentFilesOn(s.dal.rdb, s.dal.attachments.r, ids)
	if err != nil {
		internalError(w, err)
		return
	}
	now := nowSecs()
	out := make([]attachmentChangeDTO, 0, len(ids))
	for _, id := range ids {
		if a, deleted := deletions[id]; deleted {
			out = append(out, attachmentChangeDTOOf(id, a, now))
			continue
		}
		mime, filename := attachmentFacts(files[id].mime, files[id].filename)
		out = append(out, attachmentChangeDTO{ID: id, Filename: filename, Mime: mime})
	}
	writeJSON(w, http.StatusOK, attachmentChangeListDTO{Attachments: out})
}

// publishAttachmentHolders has the cockpit read again whatever shows the files.
// To the owner only: a member acts on these topics, and nobody is told about a
// deletion (owner ruling); they see it when they read the message.
func (s *apiServer) publishAttachmentHolders(refs []blobRef, trigger string) {
	held, err := s.attachmentHoldersOf(refs)
	if err != nil {
		log.Printf("[attachments] open screens were not told about a change: %v", err)
		return
	}
	// One per conversation, whichever side sent each message: an open chat reads
	// again for every delta it gets, and one call may touch thousands of messages.
	inConversation := map[[2]string][]string{}
	for _, id := range slices.Sorted(maps.Keys(held.messages)) {
		m := held.messages[id]
		pair := [2]string{min(m.Sender, m.Recipient), max(m.Sender, m.Recipient)}
		inConversation[pair] = append(inConversation[pair], id)
	}
	pairs := slices.SortedFunc(maps.Keys(inConversation), func(a, b [2]string) int { return slices.Compare(a[:], b[:]) })
	for _, pair := range pairs {
		s.hub.Publish("chat", "patch", "chat", wireOwnerID+"::"+pair[0]+"::"+pair[1],
			map[string]any{"from": pair[0], "to": pair[1], chatFilesChangedInKey: inConversation[pair]},
			audienceOwnerOnly(), trigger)
	}
	for _, id := range slices.Sorted(maps.Keys(held.cards)) {
		s.publishReplyCardToOwnerOnly(held.cards[id], trigger)
	}
	told := map[string]bool{}
	for _, id := range slices.Sorted(maps.Keys(held.tasks)) {
		if t := held.tasks[id]; !told[t.ID] {
			told[t.ID] = true
			s.publishTaskTo(t.ID, t.Status, t.Priority, audienceOwnerOnly(), trigger)
		}
	}
}
