// Values the server and the cockpit must agree on are written once, here in
// package main, and rendered by `ocserverd shared-values` (bin/gen-shared-values)
// into committed files the other sides read:
//
//	docs/design/shared-values.json              conformance, and the limits in MCP tool text
//	frontend/src/lib/sharedValues.generated.ts  the cockpit
//	docs/design/api-error-envelope.codes.json   the cockpit's mock seam and conformance
//
// Only VALUES travel. Each side keeps its own rule code and that code's tests.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

const (
	sharedValuesGeneratedBy = "bin/gen-shared-values"
	// bin/gen-shared-values requires this line before believing anything ran.
	sharedValuesWriteMarker = "[gen-shared-values] wrote"
)

type sharedBootDoc struct {
	Kind            string   `json:"kind"`
	Keys            []string `json:"keys"`
	ReadOnly        bool     `json:"read_only"`
	HasHead         bool     `json:"has_head"`
	CapCharsDefault int      `json:"cap_chars_default"`
}

type sharedDocCapChars struct {
	DutyDefault      int `json:"duty_default"`
	InsightDefault   int `json:"insight_default"`
	ManualSopDefault int `json:"manual_sop_default"`
	TaskEventDefault int `json:"task_event_default"`
	Min              int `json:"min"`
	Max              int `json:"max"`
}

type sharedImageCaps struct {
	AvatarBytes        int `json:"avatar_bytes"`
	AvatarValueLen     int `json:"avatar_value_len"`
	NavIconBytes       int `json:"nav_icon_bytes"`
	NavIconValueLen    int `json:"nav_icon_value_len"`
	BackgroundBytes    int `json:"background_bytes"`
	BackgroundValueLen int `json:"background_value_len"`
}

type sharedValuesDocument struct {
	GeneratedBy          string            `json:"generated_by"`
	ChatBodyMaxChars     int               `json:"chat_body_max_chars"`
	ChatAttachmentsMax   int               `json:"chat_attachments_max_count"`
	AttachmentActionMax  int               `json:"attachment_action_ids_max_count"`
	ShortLabelMaxChars   int               `json:"short_label_max_chars"`
	ChatIDsMax           int               `json:"chat_ids_max_count"`
	ChatListDefault      int               `json:"chat_list_default_count"`
	ChatListMax          int               `json:"chat_list_max_count"`
	CardOptionsSingleMax int               `json:"card_options_single_max_count"`
	CardOptionsMultiMax  int               `json:"card_options_multi_max_count"`
	BootDocs             []sharedBootDoc   `json:"boot_docs"`
	DocCapChars          sharedDocCapChars `json:"doc_cap_chars"`
	ImageCaps            sharedImageCaps   `json:"image_caps"`
	NavIconKeys          []string          `json:"nav_icon_keys"`
	ReplyExcerptMaxChars int               `json:"reply_excerpt_max_chars"`
	ReplyQuoteMaxChars   int               `json:"reply_quote_max_chars"`
}

type errorCodesDocument struct {
	Note          string            `json:"_note"`
	GeneratedBy   string            `json:"generated_by"`
	ByStatus      map[string]string `json:"by_status"`
	Fallback5xx   string            `json:"fallback_5xx"`
	FallbackOther string            `json:"fallback_other"`
	BeyondStatus  map[string]string `json:"beyond_status"`
}

const errorCodesNote = "Generated from server/ocserverd/server.go (errorCodeByStatus, " +
	"errorCodeFallback5xx, errorCodeFallbackOther, errorCodesBeyondStatus) by bin/gen-shared-values; " +
	"do not edit. What the codes mean: docs/design/api-error-envelope.md."

// The boot-document caps are read through each registry row's own Cap func, so
// a row that changes which setting it answers to changes the published default
// too. The settings-backed caps get their shipped defaults, as a fresh station
// has them.
func sharedBootDocs(registry []bootDocReg) []sharedBootDoc {
	defaults := &apiServer{
		docCapCharsSystemInteraction: systemInteractionCapCharsDefault,
		docCapCharsBootSequence:      bootSequenceCapCharsDefault,
		docCapCharsOffboard:          offboardCapCharsDefault,
	}
	out := make([]sharedBootDoc, 0, len(registry))
	for _, reg := range registry {
		out = append(out, sharedBootDoc{
			Kind:            reg.Kind,
			Keys:            append([]string(nil), reg.Keys...),
			ReadOnly:        reg.ReadOnly,
			HasHead:         reg.Split,
			CapCharsDefault: reg.Cap(defaults),
		})
	}
	return out
}

func liveSharedValues() sharedValuesDocument {
	return sharedValuesDocument{
		GeneratedBy:          sharedValuesGeneratedBy,
		ChatBodyMaxChars:     chatBodyMaxChars,
		ChatAttachmentsMax:   chatAttachmentsMaxCount,
		AttachmentActionMax:  attachmentActionIDsMaxCount,
		ShortLabelMaxChars:   shortLabelMaxChars,
		ChatIDsMax:           chatByIDsMax,
		ChatListDefault:      chatListDefaultLimit,
		ChatListMax:          chatWindowMaxLimit,
		CardOptionsSingleMax: replyCardMaxOptionsSingle,
		CardOptionsMultiMax:  replyCardMaxOptionsMulti,
		BootDocs:             sharedBootDocs(bootDocRegistry),
		DocCapChars: sharedDocCapChars{
			DutyDefault:      dutyCapCharsDefault,
			InsightDefault:   contextDocMaxCharsDefault,
			ManualSopDefault: manualSopCapCharsDefault,
			TaskEventDefault: taskEventCapCharsDefault,
			Min:              minDocCapChars,
			Max:              maxDocCapChars,
		},
		ImageCaps: sharedImageCaps{
			AvatarBytes:        maxAvatarBytes,
			AvatarValueLen:     maxAvatarValueLen,
			NavIconBytes:       maxNavIconBytes,
			NavIconValueLen:    maxNavIconValueLen,
			BackgroundBytes:    maxBackgroundBytes,
			BackgroundValueLen: maxBackgroundValueLen,
		},
		NavIconKeys:          append([]string(nil), navIconKeys...),
		ReplyExcerptMaxChars: chatReplyExcerptMaxChars,
		ReplyQuoteMaxChars:   chatReplyQuoteMaxChars,
	}
}

func liveErrorCodes() errorCodesDocument {
	byStatus := make(map[string]string, len(errorCodeByStatus))
	for status, code := range errorCodeByStatus {
		byStatus[strconv.Itoa(status)] = code
	}
	beyond := make(map[string]string, len(errorCodesBeyondStatus))
	for code, when := range errorCodesBeyondStatus {
		beyond[code] = when
	}
	return errorCodesDocument{
		Note:          errorCodesNote,
		GeneratedBy:   sharedValuesGeneratedBy,
		ByStatus:      byStatus,
		Fallback5xx:   errorCodeFallback5xx,
		FallbackOther: errorCodeFallbackOther,
		BeyondStatus:  beyond,
	}
}

// encoding/json sorts map keys, so both documents render byte-stably. HTML
// escaping is off so prose such as "->" stays readable in the committed file.
func renderJSONDocument(doc any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func tsString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func renderSharedValuesTS(doc sharedValuesDocument) []byte {
	var b strings.Builder
	w := func(format string, args ...any) { fmt.Fprintf(&b, format, args...) }

	w("// Code generated by %s (ocserverd shared-values) — DO NOT EDIT.\n", doc.GeneratedBy)
	w("// Source of truth: server/ocserverd. Change the Go value, then run\n")
	w("// %s and commit this file with docs/design/shared-values.json.\n", doc.GeneratedBy)
	w("\n")

	w("/** navIconKeys (server/ocserverd/avatar_bundle.go), in nav tab order. */\n")
	w("export const NAV_ICON_KEYS = [\n")
	for _, key := range doc.NavIconKeys {
		w("  %s,\n", tsString(key))
	}
	w("] as const;\n\n")

	w("/** chatBodyMaxChars (server/ocserverd/api_chat.go), in code points. The\n")
	w(" * owner's own messages are exempt. */\n")
	w("export const CHAT_BODY_MAX_CHARS = %d;\n\n", doc.ChatBodyMaxChars)

	w("/** chatAttachmentsMaxCount (server/ocserverd/api_chat.go), per message or card. */\n")
	w("export const CHAT_ATTACHMENTS_MAX_COUNT = %d;\n\n", doc.ChatAttachmentsMax)

	w("/** attachmentActionIDsMaxCount (server/ocserverd/api_attachments.go), per delete,\n")
	w(" * restore or uses call. */\n")
	w("export const ATTACHMENT_ACTION_IDS_MAX_COUNT = %d;\n\n", doc.AttachmentActionMax)

	w("/** shortLabelMaxChars (server/ocserverd/api_chat.go), in code points. */\n")
	w("export const SHORT_LABEL_MAX_CHARS = %d;\n\n", doc.ShortLabelMaxChars)

	w("/** chatReplyExcerptMaxChars (server/ocserverd/api_chat.go), in code points. */\n")
	w("export const REPLY_EXCERPT_MAX_CHARS = %d;\n\n", doc.ReplyExcerptMaxChars)

	w("/** chatReplyQuoteMaxChars (server/ocserverd/wire.go): the quote line's length\n")
	w(" * in code points, before the ellipsis. */\n")
	w("export const REPLY_QUOTE_MAX_CHARS = %d;\n\n", doc.ReplyQuoteMaxChars)

	w("// Theme-bundle image caps (server/ocserverd/avatar_bundle.go): the decoded\n")
	w("// byte cap, and the raw data-URI length checked before decoding.\n")
	w("export const MAX_AVATAR_BYTES = %d;\n", doc.ImageCaps.AvatarBytes)
	w("export const MAX_AVATAR_VALUE_LEN = %d;\n", doc.ImageCaps.AvatarValueLen)
	w("export const MAX_NAV_ICON_BYTES = %d;\n", doc.ImageCaps.NavIconBytes)
	w("export const MAX_NAV_ICON_VALUE_LEN = %d;\n", doc.ImageCaps.NavIconValueLen)
	w("export const MAX_BACKGROUND_BYTES = %d;\n", doc.ImageCaps.BackgroundBytes)
	w("export const MAX_BACKGROUND_VALUE_LEN = %d;\n\n", doc.ImageCaps.BackgroundValueLen)

	w("// Document caps in code points (server/ocserverd/domain.go). The *_DEFAULT\n")
	w("// values are the shipped defaults of `doc.cap_chars.*` settings, except\n")
	w("// TASK_EVENT_CAP_CHARS_DEFAULT, which has no setting. MIN and MAX bound every\n")
	w("// adjustable document cap.\n")
	w("export const DOC_CAP_CHARS_DUTY_DEFAULT = %d;\n", doc.DocCapChars.DutyDefault)
	w("export const DOC_CAP_CHARS_INSIGHT_DEFAULT = %d;\n", doc.DocCapChars.InsightDefault)
	w("export const DOC_CAP_CHARS_MANUAL_SOP_DEFAULT = %d;\n", doc.DocCapChars.ManualSopDefault)
	w("export const TASK_EVENT_CAP_CHARS_DEFAULT = %d;\n", doc.DocCapChars.TaskEventDefault)
	w("export const DOC_CAP_CHARS_MIN = %d;\n", doc.DocCapChars.Min)
	w("export const DOC_CAP_CHARS_MAX = %d;\n\n", doc.DocCapChars.Max)

	w("/** bootDocRegistry (server/ocserverd/api_bootdocs.go), in registry order.\n")
	w(" * hasHead: the shipped text carries a read-only head. capCharsDefault: the\n")
	w(" * cap a fresh station applies. */\n")
	w("export const BOOT_DOCS = [\n")
	for _, d := range doc.BootDocs {
		keys := make([]string, len(d.Keys))
		for i, k := range d.Keys {
			keys[i] = tsString(k)
		}
		w("  {\n")
		w("    kind: %s,\n", tsString(d.Kind))
		w("    keys: [%s],\n", strings.Join(keys, ", "))
		w("    readOnly: %t,\n", d.ReadOnly)
		w("    hasHead: %t,\n", d.HasHead)
		w("    capCharsDefault: %d,\n", d.CapCharsDefault)
		w("  },\n")
	}
	w("] as const;\n")
	return []byte(b.String())
}

type sharedValuesOutputs struct {
	JSON, TS, ErrorCodes []byte
}

func renderSharedValues(values sharedValuesDocument, codes errorCodesDocument) (sharedValuesOutputs, error) {
	if len(values.NavIconKeys) == 0 || len(values.BootDocs) == 0 || len(codes.ByStatus) == 0 {
		return sharedValuesOutputs{}, fmt.Errorf("refusing to publish an empty list " +
			"(nav icon keys, boot documents or status codes): every reader would take it as \"nothing is allowed\"")
	}
	valuesJSON, err := renderJSONDocument(values)
	if err != nil {
		return sharedValuesOutputs{}, fmt.Errorf("marshal shared values: %w", err)
	}
	codesJSON, err := renderJSONDocument(codes)
	if err != nil {
		return sharedValuesOutputs{}, fmt.Errorf("marshal error codes: %w", err)
	}
	return sharedValuesOutputs{JSON: valuesJSON, TS: renderSharedValuesTS(values), ErrorCodes: codesJSON}, nil
}

func cmdSharedValues(args []string, out io.Writer) int {
	if len(args) != 3 {
		fmt.Fprintln(out, "usage: ocserverd shared-values <shared-values.json> <sharedValues.generated.ts> <api-error-envelope.codes.json>")
		fmt.Fprintln(out, "Run it through bin/gen-shared-values, which knows the committed paths.")
		return 2
	}
	rendered, err := renderSharedValues(liveSharedValues(), liveErrorCodes())
	if err != nil {
		fmt.Fprintf(out, "[shared-values] %v\n", err)
		return 1
	}
	files := []struct {
		path string
		blob []byte
	}{{args[0], rendered.JSON}, {args[1], rendered.TS}, {args[2], rendered.ErrorCodes}}
	paths := make([]string, 0, len(files))
	for _, f := range files {
		if err := os.WriteFile(f.path, f.blob, 0o644); err != nil {
			fmt.Fprintf(out, "[shared-values] write %s: %v\n", f.path, err)
			return 1
		}
		paths = append(paths, f.path)
	}
	fmt.Fprintf(out, "%s %s\n", sharedValuesWriteMarker, strings.Join(paths, " "))
	return 0
}
