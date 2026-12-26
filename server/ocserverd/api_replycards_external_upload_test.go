package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

type apiTestOutsideFile struct{ name, content string }

// apiTestUploadBody is a form with the parts in the order a browser sends them.
func apiTestUploadBody(t *testing.T, answer string, files ...apiTestOutsideFile) (contentType string, body []byte) {
	t.Helper()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if err := form.WriteField("answer", answer); err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		part, err := form.CreateFormFile("files", file.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(part, file.content); err != nil {
			t.Fatal(err)
		}
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	return form.FormDataContentType(), buf.Bytes()
}

func apiTestSendForm(t *testing.T, h http.Handler, token, contentType string, body io.Reader) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("POST", "/api/external-cards/"+token+"/answer", body)
	req.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var data map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil {
		t.Fatalf("non-JSON body (%d): %s", rec.Code, rec.Body)
	}
	return rec.Code, data
}

func (f apiTestExternalFixture) sendFiles(t *testing.T, token, answer string, files ...apiTestOutsideFile) (int, map[string]any) {
	t.Helper()
	contentType, body := apiTestUploadBody(t, answer, files...)
	return apiTestSendForm(t, f.h, token, contentType, bytes.NewReader(body))
}

func (f apiTestExternalFixture) upload(t *testing.T, token, answer string, files ...apiTestOutsideFile) {
	t.Helper()
	status, data := f.sendFiles(t, token, answer, files...)
	if status != http.StatusOK {
		t.Fatalf("upload: %d %v", status, data)
	}
	apiTestWantAnswerReceipt(t, data)
}

func (f apiTestExternalFixture) openForFiles(t *testing.T) (id, token string) {
	t.Helper()
	id = apiTestOpenReplyCard(t, f.h, f.kip, apiTestAskFilesBody+`null}`)
	return id, f.link(t, id)
}

func (f apiTestExternalFixture) wantStoredFiles(t *testing.T, want int) {
	t.Helper()
	var got int
	if err := f.d.rdb.QueryRow(`SELECT COUNT(*) FROM chat_attachment`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Errorf("%d files are stored, want %d", got, want)
	}
}

func apiTestSmallUploads(t *testing.T, maxBytes int) {
	t.Helper()
	was := externalAnswerFileMaxBytes
	externalAnswerFileMaxBytes = maxBytes
	t.Cleanup(func() { externalAnswerFileMaxBytes = was })
}

// A body that must not be read.
type apiTestUntouchedBody struct{ t *testing.T }

func (b apiTestUntouchedBody) Read([]byte) (int, error) {
	b.t.Error("the body was read")
	return 0, io.EOF
}

// apiTestEndlessFile is a form whose last file never ends; read counts its bytes.
type apiTestEndlessFile struct {
	head io.Reader
	read int
}

func (b *apiTestEndlessFile) Read(p []byte) (int, error) {
	n, err := b.head.Read(p)
	if errors.Is(err, io.EOF) {
		n, err = len(p), nil
		for i := range p {
			p[i] = 'x'
		}
	}
	b.read += n
	return n, err
}

func TestExternalAnswerWithFiles(t *testing.T) {
	limits := map[string]any{"max_count": 5, "max_bytes": 20971520}

	t.Run("the link offers attachments only while they are allowed and the card takes an answer", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id := f.open(t, f.kip)
		token := f.link(t, id)
		want := func(stage string, want any) {
			t.Helper()
			_, seen := f.outside(t, "GET", token, "")
			apiWantValue(t, stage, seen["attachment_limits"], want)
		}
		want("by default", nil)
		f.mustWrite(t, "PATCH", id, "/external", `{"allow_attachments":true}`)
		want("allowed", limits)
		f.mustWrite(t, "PATCH", id, "/external", `{"allow_attachments":false}`)
		want("no longer allowed", nil)
		f.mustWrite(t, "DELETE", id, "/external", "")
		f.mustWrite(t, "POST", id, "/external", `{"waiting_for":"Amy","allow_attachments":true}`)
		want("allowed as it becomes external", limits)
		f.mustWrite(t, "DELETE", id, "/external", "")
		f.mustWrite(t, "POST", id, "/external", `{"waiting_for":"Amy"}`)
		want("external once more", nil)
		f.mustWrite(t, "PATCH", id, "/external", `{"allow_attachments":true}`)
		f.answer(t, token, `{"text":"Friday"}`)
		want("answered, until the owner settles it", limits)
		f.confirm(t, id)
		want("settled", nil)
	})

	t.Run("the owner reads the files first, members once they are confirmed, and the sender only their names", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		f.upload(t, token, `{"option_idxs":[1],"text":"both attached"}`,
			apiTestOutsideFile{"plan.html", "<p>plan</p>"}, apiTestOutsideFile{"photo.PNG", "\x89PNG"})
		f.wantStoredFiles(t, 2)

		file := func(name, mime string, isImage bool) map[string]any {
			return map[string]any{"id": apiAnyString, "url": apiAnyString, "filename": name, "mime": mime, "is_image": isImage}
		}
		answer := map[string]any{"notice": apiTestOutsideNotice, "option_idxs": []any{1}, "text": "both attached", "secret_provided": false,
			"attachments": []any{file("plan.html", "text/html", false), file("photo.PNG", "image/png", true)}}
		row := map[string]any{"notice": apiTestOutsideNotice, "option_idxs": []any{1}, "options": []any{"Friday"}, "text": "both attached",
			"attachments": 2, "secret_provided": false}
		wantRead := func(reader, query string) {
			t.Helper()
			card := f.card(t, id, reader)
			apiWantValue(t, "external_answer", card["external_answer"], answer)
			apiWantValue(t, "row", apiTestReplyCardPane(t, f.h, reader, query)[0].(map[string]any)["external_answer"], row)
			for _, a := range card["external_answer"].(map[string]any)["attachments"].([]any) {
				rec := apiRequest(t, f.h, "GET", "/api/chat/attachment/"+a.(map[string]any)["id"].(string), reader, "")
				if rec.Code != http.StatusOK || rec.Header().Get("Content-Security-Policy") != "sandbox" ||
					rec.Header().Get("X-Content-Type-Options") != "nosniff" {
					t.Errorf("download: %d %v", rec.Code, rec.Header())
				}
			}
		}
		wantRead(f.owner, "")
		if card := f.card(t, id, f.kip); card["external_answer"] != nil {
			t.Errorf("the member reads %v before the owner confirmed", card["external_answer"])
		}
		said := map[string]any{"answered_ts": apiAnyNumber, "option_idxs": []any{1}, "text": "both attached", "secret_provided": false, "attachments": []any{
			map[string]any{"filename": "plan.html", "size_bytes": 11}, map[string]any{"filename": "photo.PNG", "size_bytes": 4}}}
		_, seen := f.outside(t, "GET", token, "")
		apiWantValue(t, "what the sender sees", seen["external_answer"], said)
		sent := f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any)[0].(map[string]any)["id"].(string)
		if status, data := f.outside(t, "GET", token+"/attachments/"+sent, ""); status != http.StatusNotFound {
			t.Errorf("reading the sent file through the link: want 404, got %d %v", status, data)
		}

		f.confirm(t, id)
		wantRead(f.kip, "?status=answered")
	})

	t.Run("when the owner decides anew, members read the files as part of the answer that was not used", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		f.upload(t, token, `{}`, apiTestOutsideFile{"plan.pdf", "%PDF"})
		f.mustWrite(t, "POST", id, "/answer", `{"text":"Monday"}`)
		if card := f.card(t, id, f.kip); card["external_answer"] != nil || len(card["answer"].(map[string]any)["attachments"].([]any)) != 0 {
			t.Errorf("the member reads %v", card)
		}
		for reader, field := range map[string]string{f.kip: "external_answer_not_used", f.owner: "external_answer"} {
			atts := f.card(t, id, reader)[field].(map[string]any)["attachments"].([]any)
			if len(atts) != 1 || atts[0].(map[string]any)["filename"] != "plan.pdf" {
				t.Errorf("%s = %v, want the one file", field, atts)
			}
		}
	})

	t.Run("a changed answer keeps the files it names, in their order, before the new ones, and the others are deleted", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		if status, data := f.outside(t, "POST", token+"/answer", `{"text":"x","keep_attachment_idxs":[0]}`); status != http.StatusBadRequest ||
			apiErrorMessage(t, data) != "keep_attachment_idxs names a file that the answer does not have" {
			t.Errorf("a first answer that keeps a file: got %d %v", status, data)
		}
		files := func() (names, ids []string) {
			t.Helper()
			for _, a := range f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any) {
				names = append(names, a.(map[string]any)["filename"].(string))
				ids = append(ids, a.(map[string]any)["id"].(string))
			}
			return names, ids
		}
		wantFiles := func(stage string, want ...string) {
			t.Helper()
			if names, _ := files(); strings.Join(names, " ") != strings.Join(want, " ") {
				t.Errorf("%s: %v, want %v", stage, names, want)
			}
			f.wantStoredFiles(t, len(want))
		}
		f.upload(t, token, `{}`, apiTestOutsideFile{"a.txt", "a"}, apiTestOutsideFile{"b.txt", "b"}, apiTestOutsideFile{"c.txt", "c"})
		_, ids := files()

		f.upload(t, token, `{"replaces":`+f.version(t, id)+`,"keep_attachment_idxs":[2,0,2]}`, apiTestOutsideFile{"d.txt", "d"})
		wantFiles("one dropped, one added", "a.txt", "c.txt", "d.txt")
		if status, _ := apiJSON(t, f.h, "GET", "/api/chat/attachment/"+ids[1], f.owner, ""); status != http.StatusNotFound {
			t.Errorf("the dropped file: want 404, got %d", status)
		}

		for name, idx := range map[string]string{"past the last": "3", "before the first": "-1"} {
			status, data := f.outside(t, "POST", token+"/answer", `{"text":"x","replaces":`+f.version(t, id)+`,"keep_attachment_idxs":[0,`+idx+`]}`)
			if status != http.StatusBadRequest || apiErrorMessage(t, data) != "keep_attachment_idxs names a file that the answer does not have" {
				t.Errorf("a file %s: got %d %v", name, status, data)
			}
		}
		if status, data := f.outside(t, "POST", token+"/answer", `{"text":"x","keep_attachment_idxs":[0]}`); status != http.StatusConflict {
			t.Errorf("without saying of which answer: want 409, got %d %v", status, data)
		}
		small := apiTestOutsideFile{"e.txt", "e"}
		if status, data := f.sendFiles(t, token, `{"replaces":`+f.version(t, id)+`,"keep_attachment_idxs":[0,1]}`, small, small, small, small); status != 400 ||
			apiErrorMessage(t, data) != "at most 5 files may be sent with an answer" {
			t.Errorf("two kept and four new: got %d %v", status, data)
		}
		wantFiles("after what was refused", "a.txt", "c.txt", "d.txt")

		f.change(t, id, `"keep_attachment_idxs":[0]`)
		wantFiles("a kept file alone is an answer", "a.txt")
		f.upload(t, token, `{"replaces":`+f.version(t, id)+`,"keep_attachment_idxs":[0]}`, small, small, small, small)
		wantFiles("one kept and four new", "a.txt", "e.txt", "e.txt", "e.txt", "e.txt")

		f.mustWrite(t, "PATCH", id, "/external", `{"allow_attachments":false}`)
		if status, data := f.sendFiles(t, token, `{"replaces":`+f.version(t, id)+`,"keep_attachment_idxs":[0]}`, small); status != http.StatusConflict {
			t.Errorf("a new file once attachments are turned off: want 409, got %d %v", status, data)
		}
		wantFiles("once attachments are turned off", "a.txt", "e.txt", "e.txt", "e.txt", "e.txt")
		f.change(t, id, `"keep_attachment_idxs":[0,1]`)
		wantFiles("files sent before attachments were turned off can be kept or dropped", "a.txt", "e.txt")
		f.change(t, id, `"text":"no files"`)
		wantFiles("none kept")
	})

	t.Run("nothing the link answers with lets a member download a file under review", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		status, receipt := f.sendFiles(t, token, `{}`, apiTestOutsideFile{"plan.pdf", "%PDF"}, apiTestOutsideFile{"photo.png", "\x89PNG"})
		if status != http.StatusOK {
			t.Fatalf("upload: %d %v", status, receipt)
		}
		_, page := f.outside(t, "GET", token, "")
		opensFile := func(reader, attachmentID string) bool {
			body := apiRequest(t, f.h, "GET", "/api/chat/attachment/"+url.PathEscape(attachmentID), reader, "").Body.String()
			return body == "%PDF" || body == "\x89PNG"
		}
		for _, a := range f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any) {
			if !opensFile(f.kip, a.(map[string]any)["id"].(string)) {
				t.Fatal("not even the real id opens the file, so nothing below is shown")
			}
		}
		var try func(value any)
		try = func(value any) {
			switch v := value.(type) {
			case map[string]any:
				for _, inner := range v {
					try(inner)
				}
			case []any:
				for _, inner := range v {
					try(inner)
				}
			default:
				for name, reader := range map[string]string{"author": f.kip, "bystander": f.mira} {
					if opensFile(reader, fmt.Sprint(v)) {
						t.Errorf("the %s downloads the file with %v", name, v)
					}
				}
			}
		}
		try(receipt)
		try(page)
	})

	t.Run("a dropped file that the owner has used elsewhere stays there", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		f.upload(t, token, `{}`, apiTestOutsideFile{"a.txt", "a"})
		sent := f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any)[0].(map[string]any)["id"].(string)
		if status, data := apiJSON(t, f.h, "POST", "/api/chat", f.owner, `{"to":"kip","body":"see this","attachments":[{"id":"`+sent+`"}]}`); status != 200 {
			t.Fatalf("chat: %d %v", status, data)
		}
		f.change(t, id, `"text":"no file"`)
		f.wantStoredFiles(t, 1)
	})

	t.Run("a file alone answers a card of any kind, and is no secret's value", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id := apiTestOpenReplyCard(t, f.h, f.kip, `{"external_allow_attachments":true,`+strings.TrimPrefix(apiTestAskSecretBody, "{")+`null}`)
		f.upload(t, f.link(t, id), `{"option_idxs":null,"text":""}`, apiTestOutsideFile{"where.txt", "ask Bo"})
		f.confirm(t, id)
		card := f.card(t, id, f.kip)
		if got := card["external_answer"].(map[string]any); got["secret_provided"] != false || len(got["attachments"].([]any)) != 1 {
			t.Errorf("external_answer = %v", got)
		}
		if card["status"] != "answered" || card["secret"].(map[string]any)["state"] == "provided" {
			t.Errorf("card = %v", card)
		}
	})

	t.Run("a name is one clean line and alone decides the type", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		body := strings.ReplaceAll("--b\nContent-Disposition: form-data; name=\"answer\"\n\n{}\n"+
			"--b\nContent-Disposition: form-data; name=\"files\"; filename=\"../a\tb\u202e  gnp.\u200bhtml\"\nContent-Type: image/png\n\n<p>\n--b--\n", "\n", "\r\n")
		if status, data := apiTestSendForm(t, f.h, token, "multipart/form-data; boundary=b", strings.NewReader(body)); status != http.StatusOK {
			t.Fatalf("upload: %d %v", status, data)
		}
		got := f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any)[0].(map[string]any)
		if got["filename"] != "a b gnp.html" || got["mime"] != "text/html" || got["is_image"] != false {
			t.Errorf("attachment = %v", got)
		}
	})
}

func TestExternalUploadRefusals(t *testing.T) {
	small := apiTestOutsideFile{"a.txt", "x"}

	t.Run("what breaks a rule is refused, stores nothing and leaves the card open", func(t *testing.T) {
		apiTestSmallUploads(t, 8)
		f := newAPITestExternalFixture(t)
		_, token := f.openForFiles(t)
		six := []apiTestOutsideFile{small, small, small, small, small, small}
		for _, c := range []struct {
			name, answer string
			files        []apiTestOutsideFile
			status       int
			message      string
		}{
			{"nothing at all", `{"text":" "}`, nil, 400, "an answer must carry an option, a text or a file"},
			{"too many files", `{}`, six, 400, "at most 5 files may be sent with an answer"},
			{"a file over the limit", `{}`, []apiTestOutsideFile{small, {"b.txt", "123456789"}}, 400, "a file is over the 8-byte limit"},
			{"an empty file", `{}`, []apiTestOutsideFile{small, {"b.txt", ""}}, 400, "attachment is empty"},
			{"a long name", `{}`, []apiTestOutsideFile{{strings.Repeat("n", 129), "x"}}, 400, "attachment filename is 129 chars, over the 128-char limit"},
			{"an unknown option", `{"option_idxs":[7]}`, []apiTestOutsideFile{small}, 400, "option_idxs names an option that does not exist"},
			{"an answer part over its limit", `{"text":"` + strings.Repeat("x", 1<<20) + `"}`, []apiTestOutsideFile{small}, 400, "the request is over the size limit"},
			{"an answer that is not JSON", `{`, []apiTestOutsideFile{small}, 422, "invalid request body: the arguments are not valid JSON."},
		} {
			status, data := f.sendFiles(t, token, c.answer, c.files...)
			if status != c.status || apiErrorMessage(t, data) != c.message {
				t.Errorf("%s: want %d %q, got %d %v", c.name, c.status, c.message, status, data)
			}
		}
		for name, body := range map[string]string{
			"files before the answer": "--b\r\nContent-Disposition: form-data; name=\"files\"; filename=\"a.txt\"\r\n\r\nx\r\n--b--\r\n",
			"a second answer": "--b\r\nContent-Disposition: form-data; name=\"answer\"\r\n\r\n{}\r\n" +
				"--b\r\nContent-Disposition: form-data; name=\"answer\"\r\n\r\n{}\r\n--b--\r\n",
		} {
			status, data := apiTestSendForm(t, f.h, token, "multipart/form-data; boundary=b", strings.NewReader(body))
			if status != 400 || apiErrorMessage(t, data) != "expected one answer part and then only files" {
				t.Errorf("%s: got %d %v", name, status, data)
			}
		}
		f.wantStoredFiles(t, 0)
		five := []apiTestOutsideFile{{"b.txt", "12345678"}, small, small, small, small}
		f.upload(t, token, `{}`, five...)
		f.wantStoredFiles(t, 5)
	})

	t.Run("reading stops at the first limit that is passed", func(t *testing.T) {
		apiTestSmallUploads(t, 1000)
		f := newAPITestExternalFixture(t)
		_, token := f.openForFiles(t)
		contentType, whole := apiTestUploadBody(t, `{}`, apiTestOutsideFile{"a.txt", "END"})
		endless := &apiTestEndlessFile{head: bytes.NewReader(whole[:bytes.Index(whole, []byte("END"))])}
		status, data := apiTestSendForm(t, f.h, token, contentType, endless)
		if status != 400 || apiErrorMessage(t, data) != "a file is over the 1000-byte limit" {
			t.Errorf("want 400, got %d %v", status, data)
		}
		// The multipart reader fills its buffer of 4 KiB at a time.
		if endless.read > 16<<10 {
			t.Errorf("%d bytes were read for a limit of 1000", endless.read)
		}

		junk := &apiTestEndlessFile{head: strings.NewReader("")}
		status, data = apiTestSendForm(t, f.h, token, contentType, junk)
		if status != 400 || junk.read > 2<<20 {
			t.Errorf("a body without parts: %d %v after %d bytes", status, data, junk.read)
		}
	})

	t.Run("the link, the card and the setting are judged before the body is read", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		off := f.link(t, f.open(t, f.kip))
		settled, answered := f.openForFiles(t)
		f.settle(t, settled, `{"text":"Friday"}`)
		for token, want := range map[string]struct {
			status  int
			message string
		}{
			off:         {409, "this question does not take attachments"},
			answered:    {409, "this question has already been answered"},
			"rc-1.abcd": {404, "this link is not valid; ask whoever sent it to you for a new one"},
		} {
			status, data := apiTestSendForm(t, f.h, token, "multipart/form-data; boundary=b", apiTestUntouchedBody{t})
			if status != want.status || apiErrorMessage(t, data) != want.message {
				t.Errorf("want %d %q, got %d %v", want.status, want.message, status, data)
			}
		}
	})

	t.Run("a change that does not name the current answer is refused before its files are read", func(t *testing.T) {
		apiTestSmallUploads(t, 1000)
		f := newAPITestExternalFixture(t)
		_, token := f.openForFiles(t)
		f.upload(t, token, `{}`, small)
		for _, answer := range []string{`{}`, `{"replaces":5}`} {
			contentType, whole := apiTestUploadBody(t, answer, apiTestOutsideFile{"a.txt", "END"})
			endless := &apiTestEndlessFile{head: bytes.NewReader(whole[:bytes.Index(whole, []byte("END"))])}
			status, data := apiTestSendForm(t, f.h, token, contentType, endless)
			if status != http.StatusConflict || apiErrorMessage(t, data) != "this question has already been answered" {
				t.Errorf("%s: want 409, got %d %v", answer, status, data)
			}
			if endless.read > 16<<10 {
				t.Errorf("%s: %d bytes were read", answer, endless.read)
			}
		}
		f.wantStoredFiles(t, 1)
	})

	t.Run("a card receives one upload at a time, and another card is not held up", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		_, token := f.openForFiles(t)
		_, other := f.openForFiles(t)
		contentType, body := apiTestUploadBody(t, `{}`, small)
		stalled, sender := io.Pipe()
		var wg sync.WaitGroup
		wg.Add(1)
		var status int
		go func() {
			defer wg.Done()
			status, _ = apiTestSendForm(t, f.h, token, contentType, stalled)
		}()
		if _, err := sender.Write(body[:20]); err != nil {
			t.Fatal(err)
		}
		if got, data := f.sendFiles(t, token, `{}`, small); got != http.StatusTooManyRequests ||
			apiErrorMessage(t, data) != "files for this question are still being received; try again in a moment" {
			t.Errorf("a second upload: want 429, got %d %v", got, data)
		}
		f.upload(t, other, `{}`, small)
		_, _ = sender.Write(body[20:])
		sender.Close()
		wg.Wait()
		if status != http.StatusOK {
			t.Errorf("the first upload: want 200, got %d", status)
		}
	})

	t.Run("nor may a change come in beside another", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		f.answer(t, token, `{"text":"Friday"}`)
		if !f.api.externalUploads.take(id) {
			t.Fatal("the card is receiving files already")
		}
		answer := `{"replaces":` + f.version(t, id) + `}`
		if status, data := f.sendFiles(t, token, answer, small); status != http.StatusTooManyRequests {
			t.Errorf("want 429, got %d %v", status, data)
		}
		f.api.externalUploads.free(id)
		f.upload(t, token, answer, small)
	})

	t.Run("a sender who stalls is cut off, and can then send again", func(t *testing.T) {
		was := externalUploadIdleLimit
		externalUploadIdleLimit = 50 * time.Millisecond
		t.Cleanup(func() { externalUploadIdleLimit = was })
		f := newAPITestExternalFixture(t)
		_, token := f.openForFiles(t)
		station := httptest.NewServer(f.h)
		defer station.Close()
		contentType, body := apiTestUploadBody(t, `{}`, small)
		stalled, sender := io.Pipe()
		defer sender.Close()
		go func() { _, _ = sender.Write(body[:len(body)-10]) }()
		res, err := http.Post(station.URL+"/api/external-cards/"+token+"/answer", contentType, stalled)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusRequestTimeout {
			t.Errorf("want 408, got %d", res.StatusCode)
		}
		f.wantStoredFiles(t, 0)
		f.upload(t, token, `{}`, small)
	})
}
