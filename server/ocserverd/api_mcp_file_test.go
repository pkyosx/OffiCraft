package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"
)

const mcpNoSuchFile = "Mira has not sent the user a file with this id. Use the file id listed with the message."

// sendsFile stores a message with one file, both named after id.
func (st mcpStack) sendsFile(t *testing.T, from, to, id, mime, name string, data []byte) {
	t.Helper()
	if err := st.dal.PutChatAttachment(ChatAttachment{ID: id, Mime: mime, Filename: &name, Data: data}); err != nil {
		t.Fatal(err)
	}
	if err := st.dal.PutChat(ChatMessage{ID: "c-" + id, Sender: from, Recipient: to, TS: nowSecs(),
		Meta: map[string]any{"attachments": []any{map[string]any{"id": id, "mime": mime, "filename": name}}}}); err != nil {
		t.Fatal(err)
	}
}

// showFile is what show_file says of a file of Mira's, and the image with it.
func (st mcpStack) showFile(t *testing.T, bearer, id string) (said string, image map[string]any, isError bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": "show_file", "arguments": map[string]any{"member": "Mira", "file": id}}})
	status, out := st.rpc(t, bearer, string(body))
	result, _ := out["result"].(map[string]any)
	if status != 200 || result == nil {
		t.Fatalf("show_file answered %d %v", status, out)
	}
	content := result["content"].([]any)
	if len(content) > 1 {
		image = content[1].(map[string]any)
	}
	return content[0].(map[string]any)["text"].(string), image, result["isError"].(bool)
}

// link is the path of the link show_file gives for a file of Mira's.
func (st mcpStack) link(t *testing.T, bearer, id string) string {
	t.Helper()
	said, _, isError := st.showFile(t, bearer, id)
	found := regexp.MustCompile(`(?m)^` + regexp.QuoteMeta(st.srv.URL) + `(/mcp/file/[A-Za-z0-9_.-]+)$`).FindStringSubmatch(said)
	if isError || found == nil {
		t.Fatalf("show_file %s: %v %q", id, isError, said)
	}
	return found[1]
}

type mcpOpened struct {
	status int
	body   string
	header http.Header
}

func (st mcpStack) open(t *testing.T, method, path, byteRange string) mcpOpened {
	t.Helper()
	req, err := http.NewRequest(method, st.srv.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return mcpOpened{resp.StatusCode, string(raw), resp.Header}
}

// refused checks the one refusal, for a whole file and for a part of it.
func (st mcpStack) refused(t *testing.T, what, path string) {
	t.Helper()
	const want = `{"error":{"code":"not_found","message":"this link is not valid or no longer works"}}`
	for _, byteRange := range []string{"", "bytes=0-1"} {
		got := st.open(t, "GET", path, byteRange)
		if got.status != 404 || strings.TrimSpace(got.body) != want || got.header.Get("Cache-Control") != "private, no-store" {
			t.Errorf("%s, range %q: %d %q %q, want 404 %s", what, byteRange, got.status, got.body, got.header.Get("Cache-Control"), want)
		}
	}
}

func TestMcpShowFile(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	png := func(size int) []byte { return append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, size-8)...) }
	const linkNote = "\nThe link works for 1 hour. Until then anyone who has it can open the file without logging in: tell the user."
	const notShown = "\nThe image itself is not in this result: only a PNG, JPEG, GIF or WebP of at most 96 KB is."
	for _, c := range []struct {
		id, mime, name string
		data           []byte
		after          string
		shown          string
	}{
		{"att-small", "image/png", "plan.png", png(96 << 10), "", "image/png"},
		{"att-large", "image/png", "large.png", png(96<<10 + 1), notShown, ""},
		{"att-svg", "image/svg+xml", "a.svg", []byte("<svg/>"), notShown, ""},
		{"att-jpeg", "image/png", "really a jpeg.png", []byte{0xff, 0xd8, 0xff, 0}, "", "image/jpeg"},
		{"att-video", "video/mp4", "clip.mp4", []byte("video"), "", ""},
		{"att-named", "application/octet-stream", "named.png", png(9), "", ""},
	} {
		st.sendsFile(t, "mira", wireOwnerID, c.id, c.mime, c.name, c.data)
		said, image, isError := st.showFile(t, access, c.id)
		lines := strings.SplitN(said, "\n", 3)
		if isError || len(lines) != 3 || lines[0] != "File from Mira: "+c.name || "\n"+lines[2] != linkNote+c.after {
			t.Errorf("%s: %v %q", c.id, isError, said)
		}
		if c.shown == "" {
			if image != nil {
				t.Errorf("%s came with an image", c.id)
			}
			continue
		}
		if image["type"] != "image" || image["mimeType"] != c.shown || image["data"] != base64.StdEncoding.EncodeToString(c.data) {
			t.Errorf("%s: the image is %v %v", c.id, image["type"], image["mimeType"])
		}
		if raw, _ := json.Marshal(image); len(raw)+len(said) > 150_000 {
			t.Errorf("%s: the result has %d characters", c.id, len(raw)+len(said))
		}
	}

	st.sendsFile(t, "m-kip", wireOwnerID, "att-kips", "text/plain", "a.txt", []byte("x"))
	st.sendsFile(t, "mira", "m-kip", "att-between", "text/plain", "a.txt", []byte("x"))
	st.sendsFile(t, wireOwnerID, "mira", "att-owners", "text/plain", "a.txt", []byte("x"))
	st.sendsFile(t, "mira", wireOwnerID, "att-deleted", "text/plain", "a.txt", []byte("x"))
	st.deletesMessage(t, "c-att-deleted")
	for _, id := range []string{"att-none", "att-kips", "att-between", "att-owners", "att-deleted", ""} {
		if said, image, isError := st.showFile(t, access, id); !isError || said != mcpNoSuchFile || image != nil {
			t.Errorf("%q: %v %q, want %q", id, isError, said, mcpNoSuchFile)
		}
	}

	st.set(t, `{"can_read":false}`)
	if said, image, isError := st.showFile(t, access, "att-small"); !isError || !strings.HasPrefix(said, "Reading is off for this connection.") || image != nil {
		t.Errorf("with reading off: %v %q", isError, said)
	}
	st.set(t, `{"can_read":true,"all_members":false,"member_ids":["m-kip"]}`)
	if said, image, isError := st.showFile(t, access, "att-small"); !isError || !strings.HasPrefix(said, `This connection does not reach "Mira"`) || image != nil {
		t.Errorf("a member not covered: %v %q", isError, said)
	}
}

// deletesMessage: no route deletes a member's message, only the owner's own.
func (st mcpStack) deletesMessage(t *testing.T, id string) {
	t.Helper()
	if err := st.dal.MarkChatDeleted(id, nowSecs()); err != nil {
		t.Fatal(err)
	}
}

func TestMcpFileLinkServes(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	for _, c := range []struct{ id, mime, name, wantType, wantDisposition string }{
		{"att-png", "image/png", "圖 a.png", "image/png", `inline; filename=" a.png"; filename*=UTF-8''%E5%9C%96+a.png`},
		{"att-mp4", "video/mp4", "clip.mp4", "video/mp4", `inline; filename="clip.mp4"; filename*=UTF-8''clip.mp4`},
		{"att-svg", "image/svg+xml", "a.svg", "image/svg+xml", `attachment; filename="a.svg"; filename*=UTF-8''a.svg`},
		{"att-html", "text/html", "a.html", "text/html", `attachment; filename="a.html"; filename*=UTF-8''a.html`},
		{"att-pdf", "application/pdf", "a.pdf", "application/pdf", `attachment; filename="a.pdf"; filename*=UTF-8''a.pdf`},
		{"att-unknown", "application/octet-stream", "a.png", "application/octet-stream", `attachment; filename="a.png"; filename*=UTF-8''a.png`},
		{"att-untyped", "", "a.png", "application/octet-stream", `attachment; filename="a.png"; filename*=UTF-8''a.png`},
		{"att-page", "text/html; charset=utf-8", "a.png", "text/html", `attachment; filename="a.png"; filename*=UTF-8''a.png`},
	} {
		st.sendsFile(t, "mira", wireOwnerID, c.id, c.mime, c.name, []byte("0123456789"))
		link := st.link(t, access, c.id)
		for _, ask := range []struct {
			method, byteRange string
			status            int
			body, length      string
		}{{"GET", "", 200, "0123456789", "10"}, {"GET", "bytes=2-4", 206, "234", "3"}, {"HEAD", "", 200, "", "10"}} {
			got := st.open(t, ask.method, link, ask.byteRange)
			if got.status != ask.status || got.body != ask.body {
				t.Errorf("%s %s %q: %d %q", c.id, ask.method, ask.byteRange, got.status, got.body)
			}
			for name, want := range map[string]string{
				"Content-Type": c.wantType, "Content-Disposition": c.wantDisposition, "Content-Length": ask.length,
				"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
				"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
			} {
				if got.header.Get(name) != want {
					t.Errorf("%s %s %q: %s = %q, want %q", c.id, ask.method, ask.byteRange, name, got.header.Get(name), want)
				}
			}
		}
	}
}

func TestMcpFileLinkRefuses(t *testing.T) {
	// Each case starts from a link that works.
	start := func(t *testing.T) (st mcpStack, access, link string) {
		t.Helper()
		st = newMcpStack(t)
		access, _ = st.connect(t, "Claude")
		st.sendsFile(t, "mira", wireOwnerID, "att-1", "text/plain", "a.txt", []byte("0123456789"))
		link = st.link(t, access, "att-1")
		if got := st.open(t, "GET", link, ""); got.status != 200 || got.body != "0123456789" {
			t.Fatalf("the link does not work to begin with: %+v", got)
		}
		return st, access, link
	}
	for name, change := range map[string]func(*testing.T, mcpStack){
		"the message was deleted": func(t *testing.T, st mcpStack) { st.deletesMessage(t, "c-att-1") },
		"the tool was disconnected": func(t *testing.T, st mcpStack) {
			if status, out := st.owner(t, "DELETE", "/api/mcp-connections/"+st.connections(t)[0].ID, ""); status != 200 {
				t.Fatalf("disconnect answered %d %v", status, out)
			}
		},
		"reading was turned off": func(t *testing.T, st mcpStack) { st.set(t, `{"can_read":false}`) },
		"the member is no longer covered": func(t *testing.T, st mcpStack) {
			st.set(t, `{"all_members":false,"member_ids":["m-kip"]}`)
		},
		"the member left": func(t *testing.T, st mcpStack) { st.removeMember(t, "mira") },
	} {
		t.Run(name, func(t *testing.T) {
			st, _, link := start(t)
			change(t, st)
			st.refused(t, name, link)
		})
	}

	t.Run("after an hour", func(t *testing.T) {
		st, _, link := start(t)
		token := strings.TrimPrefix(link, "/mcp/file/")
		if openMcpFile(st.api.keys, token, time.Now().Add(59*time.Minute)) == nil {
			t.Error("the link ends within 59 minutes")
		}
		if openMcpFile(st.api.keys, token, time.Now().Add(61*time.Minute)) != nil {
			t.Error("the link still works after 61 minutes")
		}
		st.refused(t, "an expired link", st.signed(t, "att-1", -1))
	})

	t.Run("a file the link may not be for", func(t *testing.T) {
		st, _, _ := start(t)
		st.sendsFile(t, "m-kip", wireOwnerID, "att-kips", "text/plain", "a.txt", []byte("x"))
		st.sendsFile(t, "mira", "m-kip", "att-between", "text/plain", "a.txt", []byte("x"))
		st.sendsFile(t, wireOwnerID, "mira", "att-owners", "text/plain", "a.txt", []byte("x"))
		if got := st.open(t, "GET", st.signed(t, "att-1", 60), ""); got.status != 200 {
			t.Fatalf("a link signed here does not work: %+v", got)
		}
		for _, id := range []string{"att-kips", "att-between", "att-owners", "att-none"} {
			st.refused(t, id, st.signed(t, id, 60))
		}
	})

	t.Run("a token that was changed", func(t *testing.T) {
		st, _, link := start(t)
		st.sendsFile(t, "mira", wireOwnerID, "att-2", "text/plain", "b.txt", []byte("other"))
		body, sig, _ := strings.Cut(strings.TrimPrefix(link, "/mcp/file/"), ".")
		raw, _ := base64.RawURLEncoding.DecodeString(body)
		swapped := base64.RawURLEncoding.EncodeToString(bytes.Replace(raw, []byte("att-1"), []byte("att-2"), 1))
		flipped := "A" + sig[1:]
		if sig[0] == 'A' {
			flipped = "B" + sig[1:]
		}
		for what, token := range map[string]string{
			"another attachment id": swapped + "." + sig, "another signature": body + "." + flipped,
			"no signature": body, "an empty signature": body + ".", "nonsense": "nonsense",
		} {
			st.refused(t, what, "/mcp/file/"+token)
		}
	})
}

// signed is a link to a file as if from Mira, properly signed by the station.
func (st mcpStack) signed(t *testing.T, id string, seconds int64) string {
	t.Helper()
	token, err := sealMcpFile(st.api.keys, mcpFileGrant{AttachmentID: id, MemberID: "mira",
		ConnectionID: st.connections(t)[0].ID, Expires: time.Now().Unix() + seconds})
	if err != nil || token == "" {
		t.Fatalf("sign: %q %v", token, err)
	}
	return "/mcp/file/" + token
}

func TestMcpFileLinkIsNoOtherSignature(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.sendsFile(t, "mira", wireOwnerID, "att-1", "text/plain", "a.txt", []byte("file"))
	token := strings.TrimPrefix(st.link(t, access, "att-1"), "/mcp/file/")
	body, sig, _ := strings.Cut(token, ".")

	_, out := st.owner(t, "GET", "/api/chat/attachments/att-1/share-link", "")
	shareLink := out["url"].(string)
	if got := st.open(t, "GET", shareLink, ""); got.status != 200 || got.body != "file" {
		t.Fatalf("the share link does not work: %+v", got)
	}
	_, shareSig, _ := strings.Cut(shareLink, "?sig=")
	secret := st.api.keys.signingSecret()
	for what, other := range map[string]string{
		"a share sig":                 shareSig,
		"an attachment id and sig":    "att-1." + shareSig,
		"signed as a share link":      body + "." + mcpMAC(deriveShareKey(secret), body),
		"signed as a comparison":      body + "." + mcpMAC(deriveDiffKey(secret), body),
		"signed as a tool's own name": body + "." + mcpClientMAC(secret, body),
	} {
		st.refused(t, what, "/mcp/file/"+other)
	}

	for what, path := range map[string]string{
		"the token as a sig":          "/api/chat/attachment/att-1?sig=" + token,
		"the signature as a sig":      "/api/chat/attachment/att-1?sig=" + sig[:32],
		"the signed text and its sig": "/api/chat/attachment/" + body + "?sig=" + sig[:32],
	} {
		if got := st.open(t, "GET", path, ""); got.status != 401 {
			t.Errorf("%s at the share route: %d %q, want 401", what, got.status, got.body)
		}
	}
	if st.api.openMcpClient(token) != nil {
		t.Error("the token passes for a tool's registration")
	}
}

// A file from before attachments had a database of their own opens the same
// before and after it is moved there, and a deleted one does not open.
func TestMcpFileMoved(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	name := "a.png"
	attTestPutLegacy(t, st.dal, ChatAttachment{ID: "att-1", Mime: "image/png", Filename: &name, Data: []byte("old file")})
	if err := st.dal.PutChat(ChatMessage{ID: "c-1", Sender: "mira", Recipient: wireOwnerID, TS: nowSecs(),
		Meta: map[string]any{"attachments": []any{map[string]any{"id": "att-1"}}}}); err != nil {
		t.Fatal(err)
	}
	link := st.link(t, access, "att-1")
	opens := func(when string) {
		t.Helper()
		if got := st.open(t, "GET", link, ""); got.status != 200 || got.body != "old file" || got.header.Get("Content-Type") != "image/png" {
			t.Errorf("%s: %+v", when, got)
		}
	}
	opens("before the move")
	var dbPath string
	if err := st.dal.rdb.QueryRow(`SELECT file FROM pragma_database_list WHERE name = 'main'`).Scan(&dbPath); err != nil {
		t.Fatal(err)
	}
	if err := st.dal.moveLegacyAttachments(dbPath, 0); err != nil {
		t.Fatal(err)
	}
	if left := attTestLegacyIDs(t, st.dal); len(left) != 0 {
		t.Fatalf("not moved: %v", left)
	}
	opens("after the move")
	st.link(t, access, "att-1")
	attTestDelete(t, st.dal, "att-1")
	if got := st.open(t, "GET", link, ""); got.status != 404 {
		t.Errorf("after it was deleted: %+v, want 404", got)
	}
}

func TestMcpFileUnreadable(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.sendsFile(t, "mira", wireOwnerID, "att-1", "text/plain", "a.txt", []byte("file"))
	link := st.link(t, access, "att-1")
	st.dal.useAttachments(&attachmentStore{unavailable: errAttachmentStoreUnavailable})
	logs := apiCaptureStandardLog(t)
	if got := st.open(t, "GET", link, ""); got.status != 500 || got.header.Get("Cache-Control") != "private, no-store" {
		t.Errorf("the link: %+v, want 500", got)
	}
	if said, _, isError := st.showFile(t, access, "att-1"); !isError || said != "OffiCraft could not do this right now; nothing was sent." {
		t.Errorf("show_file: %v %q", isError, said)
	}
	if logged := logs.String(); !strings.Contains(logged, "internal error") || strings.Contains(logged, "/mcp/file") ||
		strings.Contains(logged, strings.TrimPrefix(link, "/mcp/file/")) {
		t.Errorf("logged %q", logged)
	}
}

func TestMcpFileFollowsADeletionOfTheFile(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.sendsFile(t, "mira", wireOwnerID, "att-plan", "text/plain", "plan.txt", []byte("the plan"))
	link := st.link(t, access, "att-plan")

	if status, out := st.owner(t, "POST", "/api/attachments/delete", `{"ids":["att-plan"]}`); status != 200 {
		t.Fatalf("delete answered %d %v", status, out)
	}
	st.refused(t, "the link of a deleted file", link)
	if said, image, isError := st.showFile(t, access, "att-plan"); !isError || said != "This file was deleted." || image != nil {
		t.Fatalf("show_file of a deleted file: %v %q", isError, said)
	}

	if status, out := st.owner(t, "POST", "/api/attachments/restore", `{"ids":["att-plan"]}`); status != 200 {
		t.Fatalf("restore answered %d %v", status, out)
	}
	if got := st.open(t, "GET", link, ""); got.status != 200 || got.body != "the plan" {
		t.Fatalf("the same link after the restore: %d %q", got.status, got.body)
	}
}
