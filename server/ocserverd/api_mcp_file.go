package main

// show_file of the MCP server for AI tools (api_mcp_inlet.go), and the link it
// gives: one file a member sent the owner, for an hour.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"strings"
	"time"
)

const (
	mcpFilePath = "/mcp/file/"
	mcpFileTTL  = time.Hour

	// Claude cuts a tool result near 150,000 characters; as base64 this is 131,072.
	mcpShownImageMaxBytes = 96 << 10

	mcpFileRefusal = "this link is not valid or no longer works"
)

type mcpFileGrant struct {
	AttachmentID string `json:"a"`
	MemberID     string `json:"m"`
	ConnectionID string `json:"c"`
	Expires      int64  `json:"e"`
}

func mcpFileMAC(secret []byte, body string) string {
	return mcpMAC(deriveLinkKey("officraft.mcp-file.hmac.v1:", secret), body)
}

// sealMcpFile answers "" while there is no signing key.
func sealMcpFile(kr *keyring, g mcpFileGrant) (string, error) {
	secret := kr.signingSecret()
	if len(secret) == 0 {
		return "", nil
	}
	raw, err := json.Marshal(g)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	return body + "." + mcpFileMAC(secret, body), nil
}

// openMcpFile is what a token grants now, or nil.
func openMcpFile(kr *keyring, token string, now time.Time) *mcpFileGrant {
	body, sig, _ := strings.Cut(token, ".")
	if !verifiesUnderAnyShareKey(kr, func(secret []byte) bool { return mcpSame(sig, mcpFileMAC(secret, body)) }) {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	var g mcpFileGrant
	if err != nil || json.Unmarshal(raw, &g) != nil || now.Unix() >= g.Expires {
		return nil
	}
	return &g
}

// mcpFile is the file as long as the connection may read it, or nil.
func (s *apiServer) mcpFile(connectionID, memberID, attachmentID string) (*ChatAttachment, error) {
	conn, covered, err := s.dal.McpReach(connectionID, memberID)
	show, _ := mcpToolNamed("show_file")
	if err != nil || conn == nil || !covered || !(&mcpCall{tool: show, conn: conn}).mayRead(McpReadableFiles) {
		return nil, err
	}
	sent, err := s.dal.HasSentOwnerFile(memberID, attachmentID)
	if err != nil || !sent {
		return nil, err
	}
	return s.dal.GetChatAttachment(attachmentID)
}

// storedAttachmentType never looks at the file name, unlike
// effectiveAttachmentMime: a name must not get a file shown on a public address.
func storedAttachmentType(att ChatAttachment) string {
	base, _, err := mime.ParseMediaType(att.Mime)
	if err != nil {
		return attachmentOctetStream
	}
	return base
}

func (s *apiServer) showMcpFile(c *mcpCall, m *Member) (string, bool) {
	if !c.mayRead(McpReadableFiles) {
		return mcpReadOff, false
	}
	att, err := s.mcpFile(c.conn.ID, m.ID, c.args.File)
	if err != nil {
		return mcpBroken, false
	}
	if att == nil {
		if sent, err := s.dal.HasSentOwnerFile(m.ID, c.args.File); err == nil && sent {
			return "This file was deleted.", false
		}
		return m.Name + " has not sent the user a file with this id. Use the file id listed with the message.", false
	}
	token, err := sealMcpFile(s.keys, mcpFileGrant{
		AttachmentID: att.ID, MemberID: m.ID, ConnectionID: c.conn.ID, Expires: time.Now().Add(mcpFileTTL).Unix(),
	})
	if err != nil || token == "" {
		return mcpBroken, false
	}
	name := resumeOneLine(attachmentFilename(*att))
	if name == "" {
		name = "no name"
	}
	said := "File from " + m.Name + ": " + name + "\n" + requestBaseURL(c.r) + mcpFilePath + token +
		"\nThe link works for 1 hour. Until then anyone who has it can open the file without logging in: tell the user."
	if !strings.HasPrefix(storedAttachmentType(*att), "image/") {
		return said, true
	}
	// By content: a tool that gets another format, or a wrong type, may fail as a whole.
	shown := sniffAttachmentMime(att.Data)
	if shown == attachmentOctetStream || len(att.Data) > mcpShownImageMaxBytes {
		return said + fmt.Sprintf("\nThe image itself is not in this result: only a PNG, JPEG, GIF or WebP of at most %d KB is.", mcpShownImageMaxBytes>>10), true
	}
	c.image = map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(att.Data), "mimeType": shown}
	return said, true
}

func (s *apiServer) HandleMcpFileMcpFileTokenGet(w http.ResponseWriter, r *http.Request, token string) {
	h := w.Header()
	h.Set("Cache-Control", "private, no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")
	var att *ChatAttachment
	if g := openMcpFile(s.keys, token, time.Now()); g != nil {
		var err error
		if att, err = s.mcpFile(g.ConnectionID, g.MemberID, g.AttachmentID); err != nil {
			writeWebhookInternalError(w, err)
			return
		}
	}
	if att == nil {
		writeError(w, http.StatusNotFound, mcpFileRefusal)
		return
	}
	mediaType := storedAttachmentType(*att)
	disposition := "attachment; "
	if mediaType != "image/svg+xml" && (strings.HasPrefix(mediaType, "image/") || strings.HasPrefix(mediaType, "video/")) {
		disposition = "inline; "
	}
	name := attachmentFilename(*att)
	if name == "" {
		name = att.ID
	}
	h.Set("Content-Disposition", disposition+dispositionFilename(name, att.ID))
	h.Set("Content-Type", mediaType)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(att.Data))
}
