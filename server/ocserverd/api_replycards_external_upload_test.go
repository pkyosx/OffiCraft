package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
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
	apiWantBody(t, data, map[string]any{"state": "review"})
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

	t.Run("the link offers attachments only while they are allowed and the card is open", func(t *testing.T) {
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
		want("answered", nil)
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
		said := map[string]any{"option_idxs": []any{1}, "text": "both attached", "attachment_names": []any{"plan.html", "photo.PNG"}, "secret_provided": false}
		_, seen := f.outside(t, "GET", token, "")
		apiWantValue(t, "what the sender sees", seen["external_answer"], said)
		sent := f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any)[0].(map[string]any)["id"].(string)
		if status, data := f.outside(t, "GET", token+"/attachments/"+sent, ""); status != http.StatusNotFound {
			t.Errorf("reading the sent file through the link: want 404, got %d %v", status, data)
		}

		f.confirm(t, id)
		wantRead(f.kip, "?status=answered")
	})

	t.Run("when the owner decides anew, only the owner still has the files", func(t *testing.T) {
		f := newAPITestExternalFixture(t)
		id, token := f.openForFiles(t)
		f.upload(t, token, `{}`, apiTestOutsideFile{"plan.pdf", "%PDF"})
		f.mustWrite(t, "POST", id, "/answer", `{"text":"Monday"}`)
		if card := f.card(t, id, f.kip); card["external_answer"] != nil || len(card["answer"].(map[string]any)["attachments"].([]any)) != 0 {
			t.Errorf("the member reads %v", card)
		}
		if raw := apiTestExternalMCP(t, f, f.kip, "get_reply_card", `{"card_id":"`+id+`"}`); strings.Contains(raw, "plan.pdf") {
			t.Errorf("the member learns of the file: %s", raw)
		}
		if atts := f.card(t, id, f.owner)["external_answer"].(map[string]any)["attachments"].([]any); len(atts) != 1 {
			t.Errorf("the owner reads %v, want the one file", atts)
		}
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
		_, answered := f.openForFiles(t)
		f.answer(t, answered, `{"text":"Friday"}`)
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
