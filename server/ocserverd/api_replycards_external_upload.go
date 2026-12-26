package main

// The files someone outside OffiCraft sends with an answer. They travel in the
// request that carries the answer and are held in memory until the card takes it,
// so nothing is stored for a person who never answers.
//
// 🔴 The sender is anonymous: every limit is checked while reading, one upload at a
// time per card, and a sender who stalls is cut off.

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"time"

	"ocserverd/txguard"
)

const (
	externalAnswerMaxFiles = 5
	// Room for the part headers around the answer and its files.
	externalUploadFramingBytes = 64 << 10

	externalUploadAnswerPart = "answer"
	externalUploadFilePart   = "files"

	externalUploadTimeLimit = 30 * time.Minute

	externalAttachmentsOffMsg = "this question does not take attachments"
	externalUploadBusyMsg     = "files for this question are still being received; try again in a moment"
	externalUploadTooManyMsg  = "at most %d files may be sent with an answer"
	externalKeptFileMsg       = "keep_attachment_ids names a file that the answer does not have"
	externalUploadTooLargeMsg = "a file is over the %d-byte limit"
	externalUploadTotalMsg    = "the request is over the size limit"
	externalUploadPartsMsg    = "expected one answer part and then only files"
	externalUploadBrokenMsg   = "could not read the files"
	externalUploadSlowMsg     = "the files took too long to arrive"
)

// Variables so that a test can send small files and stall for a short time.
var (
	externalAnswerFileMaxBytes = 20 * 1024 * 1024
	externalUploadIdleLimit    = 30 * time.Second
)

type externalAnswer struct {
	optionIdxs []int
	text       string
	// kept are references of the answer it replaces.
	kept     []any
	files    []ChatAttachment
	replaces *float64
}

func (a externalAnswer) emptyRefusal() error {
	if len(a.optionIdxs) == 0 && a.text == "" && len(a.kept)+len(a.files) == 0 {
		return refuseInTx(http.StatusBadRequest, externalAnswerEmptyMsg)
	}
	return nil
}

func externalAttachmentsGate(card ReplyCard) error {
	if !card.ExternalAllowAttachments {
		return refuseInTx(http.StatusConflict, externalAttachmentsOffMsg)
	}
	return nil
}

// externalUploadSlots holds the cards whose files are being received.
type externalUploadSlots struct {
	mu    txguard.Mutex
	taken map[string]bool
}

func (u *externalUploadSlots) take(cardID string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.taken[cardID] {
		return false
	}
	if u.taken == nil {
		u.taken = map[string]bool{}
	}
	u.taken[cardID] = true
	return true
}

func (u *externalUploadSlots) free(cardID string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	delete(u.taken, cardID)
}

func isMultipartForm(r *http.Request) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && mediaType == "multipart/form-data"
}

func receiveExternalJSONAnswer(w http.ResponseWriter, r *http.Request, card ReplyCard) (externalAnswer, error) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, externalAnswerBodyBytes))
	if err != nil {
		return externalAnswer{}, refuseInTx(http.StatusUnprocessableEntity, "could not read request body")
	}
	answer, err := decodeExternalAnswer(card, raw)
	if err != nil {
		return externalAnswer{}, err
	}
	return answer, answer.emptyRefusal()
}

func decodeExternalAnswer(card ReplyCard, raw []byte) (externalAnswer, error) {
	var body ExternalCardAnswerPostDTO
	if _, err := decodeJSONStrict(raw, &body); err != nil {
		return externalAnswer{}, refuseInTx(http.StatusUnprocessableEntity, requestBodyRefusal(err, raw, &body))
	}
	if err := externalReplacesGate(card, body.Replaces); err != nil {
		return externalAnswer{}, err
	}
	optionIdxs, text, problem := externalAnswerOf(card, body)
	if problem != "" {
		return externalAnswer{}, refuseInTx(http.StatusBadRequest, problem)
	}
	kept, err := keptExternalFiles(card, body.KeepAttachmentIds)
	if err != nil {
		return externalAnswer{}, err
	}
	return externalAnswer{optionIdxs: optionIdxs, text: text, kept: kept, replaces: body.Replaces}, nil
}

// keptExternalFiles keeps the order the files have in the card's answer.
func keptExternalFiles(card ReplyCard, ids *[]string) ([]any, error) {
	if ids == nil {
		return nil, nil
	}
	asked := map[string]bool{}
	for _, id := range *ids {
		asked[id] = true
	}
	var kept []any
	for _, ref := range card.ExternalAnswerAttachments {
		if id := attachmentRefID(ref); asked[id] {
			kept = append(kept, ref)
			delete(asked, id)
		}
	}
	if len(asked) > 0 {
		return nil, refuseInTx(http.StatusBadRequest, externalKeptFileMsg)
	}
	return kept, nil
}

func attachmentRefID(ref any) string {
	fields, _ := ref.(map[string]any)
	id, _ := fields["id"].(string)
	return id
}

// receiveExternalUpload reads the answer first, so that one no card takes is
// refused before its files arrive.
func receiveExternalUpload(w http.ResponseWriter, r *http.Request, card ReplyCard) (externalAnswer, error) {
	most := int64(externalAnswerMaxFiles)*int64(externalAnswerFileMaxBytes) + externalAnswerBodyBytes + externalUploadFramingBytes
	if r.ContentLength > most {
		return externalAnswer{}, refuseInTx(http.StatusBadRequest, externalUploadTotalMsg)
	}
	body := &uploadDeadline{ReadCloser: r.Body, conn: http.NewResponseController(w), end: time.Now().Add(externalUploadTimeLimit)}
	r.Body = http.MaxBytesReader(w, body, most)
	parts, err := r.MultipartReader()
	if err != nil {
		return externalAnswer{}, refuseInTx(http.StatusBadRequest, externalUploadBrokenMsg)
	}
	first, err := parts.NextPart()
	if err != nil {
		return externalAnswer{}, externalUploadReadRefusal(err)
	}
	if first.FormName() != externalUploadAnswerPart {
		return externalAnswer{}, refuseInTx(http.StatusBadRequest, externalUploadPartsMsg)
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, first, externalAnswerBodyBytes))
	if err != nil {
		return externalAnswer{}, externalUploadReadRefusal(err)
	}
	answer, err := decodeExternalAnswer(card, raw)
	if err != nil {
		return externalAnswer{}, err
	}
	if answer.files, err = readExternalFiles(parts, externalAnswerMaxFiles-len(answer.kept)); err != nil {
		return externalAnswer{}, err
	}
	body.disarm()
	return answer, answer.emptyRefusal()
}

func readExternalFiles(parts *multipart.Reader, most int) ([]ChatAttachment, error) {
	var files []ChatAttachment
	for {
		part, err := parts.NextPart()
		if errors.Is(err, io.EOF) {
			return files, nil
		}
		if err != nil {
			return nil, externalUploadReadRefusal(err)
		}
		if part.FormName() != externalUploadFilePart {
			return nil, refuseInTx(http.StatusBadRequest, externalUploadPartsMsg)
		}
		if len(files) == most {
			return nil, refuseInTx(http.StatusBadRequest, fmt.Sprintf(externalUploadTooManyMsg, externalAnswerMaxFiles))
		}
		raw, err := io.ReadAll(io.LimitReader(part, int64(externalAnswerFileMaxBytes)+1))
		if err != nil {
			return nil, externalUploadReadRefusal(err)
		}
		if len(raw) > externalAnswerFileMaxBytes {
			return nil, refuseInTx(http.StatusBadRequest, fmt.Sprintf(externalUploadTooLargeMsg, externalAnswerFileMaxBytes))
		}
		file, err := resolveChatAttachment(raw, onOneLine(cleanedVisibleText(part.FileName())))
		if err != nil {
			return nil, refuseInTx(http.StatusBadRequest, err.Error())
		}
		files = append(files, *file)
	}
}

func externalUploadReadRefusal(err error) error {
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		return refuseInTx(http.StatusBadRequest, externalUploadTotalMsg)
	case errors.Is(err, os.ErrDeadlineExceeded):
		return refuseInTx(http.StatusRequestTimeout, externalUploadSlowMsg)
	}
	return refuseInTx(http.StatusBadRequest, externalUploadBrokenMsg)
}

// uploadDeadline ends a body whose sender goes quiet for externalUploadIdleLimit or is
// not done by end. The server sets no read deadline of its own.
type uploadDeadline struct {
	io.ReadCloser
	conn *http.ResponseController
	end  time.Time
}

func (g *uploadDeadline) Read(p []byte) (int, error) {
	next := time.Now().Add(externalUploadIdleLimit)
	if next.After(g.end) {
		next = g.end
	}
	// Only a response writer with no connection behind it cannot take one.
	_ = g.conn.SetReadDeadline(next)
	return g.ReadCloser.Read(p)
}

// disarm keeps the deadline from ending the connection while the answer is stored.
// A refused upload keeps it, because the server still reads on a little.
func (g *uploadDeadline) disarm() {
	_ = g.conn.SetReadDeadline(time.Time{})
}
