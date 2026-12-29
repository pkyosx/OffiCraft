package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

var (
	thumbTestRed   = color.NRGBA{R: 200, G: 40, B: 40, A: 255}
	thumbTestBlue  = color.NRGBA{R: 40, G: 40, B: 200, A: 255}
	thumbTestGreen = color.NRGBA{R: 40, G: 160, B: 40, A: 255}
	thumbTestClear = color.NRGBA{}
)

// thumbTestPicture is w by h, painted by at.
func thumbTestPicture(w, h int, at func(x, y int) color.NRGBA) *image.NRGBA {
	m := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			m.SetNRGBA(x, y, at(x, y))
		}
	}
	return m
}

func thumbTestPlain(c color.NRGBA) func(int, int) color.NRGBA {
	return func(int, int) color.NRGBA { return c }
}

func thumbTestPNG(t *testing.T, m image.Image) string {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, m); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func thumbTestJPEG(t *testing.T, m image.Image) string {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, m, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// thumbTestTurned puts an EXIF orientation behind the start of a JPEG.
func thumbTestTurned(jpg string, orientation byte) string {
	exif := "Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x01" +
		"\x01\x12\x00\x03\x00\x00\x00\x01\x00" + string([]byte{orientation}) + "\x00\x00" + "\x00\x00\x00\x00"
	return jpg[:2] + "\xff\xe1\x00" + string([]byte{byte(len(exif) + 2)}) + exif + jpg[2:]
}

// thumbTestProgressive is 64 by 64, 4:2:0, plain red; Go cannot write one.
func thumbTestProgressive(t *testing.T) string {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wgARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAWAQEBAQAAAAAAAAAAAAAAAAAABAX/2gAMAwEAAhADEAAAAYhPrgAAAAAAAAAAAAAAf//EABQQAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQEAAQUCAf/EABQRAQAAAAAAAAAAAAAAAAAAAED/2gAIAQMBAT8BB//EABQRAQAAAAAAAAAAAAAAAAAAAED/2gAIAQIBAT8BB//EABQQAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQEABj8CAf/EABQQAQAAAAAAAAAAAAAAAAAAAGD/2gAIAQEAAT8hAf/aAAwDAQACAAMAAAAQ++++++++++++++++/8QAFBEBAAAAAAAAAAAAAAAAAAAAQP/aAAgBAwEBPxAH/8QAFBEBAAAAAAAAAAAAAAAAAAAAQP/aAAgBAgEBPxAH/8QAFBABAAAAAAAAAAAAAAAAAAAAYP/aAAgBAQABPxAB/9k=")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// thumbTestInterlaced is 64 by 64, plain red; Go cannot write one.
func thumbTestInterlaced(t *testing.T) string {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAFSDNYfAAAAV0lEQVR42u3PMQkAAAhFQePYP4WxLODipnDgJp/HRWWOFx6nHgYGBgZfBgICAgICAgICAgICAgICAgICApcPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGB9DaimgQBCrny5AAAAAElFTkSuQmCC")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func thumbTestUpload(t *testing.T, h http.Handler, owner, filename, body string) string {
	t.Helper()
	status, uploaded := apiJSON(t, h, "POST", "/api/chat/attachments?filename="+filename, owner, body)
	if status != 200 {
		t.Fatalf("upload %s: %d %v", filename, status, uploaded)
	}
	return uploaded["id"].(string)
}

func thumbTestGet(t *testing.T, h http.Handler, owner, id string) *httptest.ResponseRecorder {
	t.Helper()
	return apiRequest(t, h, "GET", "/api/chat/attachment/"+id+"?size=thumbnail", owner, "")
}

func thumbTestWantColor(t *testing.T, what string, m image.Image, x, y int, want color.NRGBA) {
	t.Helper()
	got := color.NRGBAModel.Convert(m.At(x, y)).(color.NRGBA)
	near := func(a, b uint8) bool { return max(a, b)-min(a, b) <= 12 }
	if !near(got.R, want.R) || !near(got.G, want.G) || !near(got.B, want.B) || !near(got.A, want.A) {
		t.Fatalf("%s: at %d,%d: want about %v, got %v", what, x, y, want, got)
	}
}

// thumbTestKept lists the thumbnails in the attachments' file, and checks that
// each has both its rows.
func thumbTestKept(t *testing.T, d *DAL) []string {
	t.Helper()
	rows := func(table string) []string {
		ids, err := idsOf(d.attachments.r.Query(`SELECT id FROM ` + table + ` WHERE id LIKE '%.thumbnail-%' ORDER BY id`))
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	ids := rows("attachment")
	if contents := rows("attachment_content"); !slices.Equal(ids, contents) {
		t.Fatalf("rows %v, contents %v", ids, contents)
	}
	return ids
}

func thumbTestWantKept(t *testing.T, d *DAL, what string, want ...string) {
	t.Helper()
	if got := thumbTestKept(t, d); !slices.Equal(got, want) {
		t.Fatalf("%s: want the thumbnails %v, got %v", what, want, got)
	}
}

func TestAttachmentThumbnail(t *testing.T) {
	t.Run("a picture answers the middle square, 132 pixels wide, and is only asked for again, never kept without asking", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		wide := thumbTestPicture(600, 300, func(x, y int) color.NRGBA {
			switch {
			case x < 150 || x >= 450:
				return thumbTestGreen
			case y < 150:
				return thumbTestRed
			}
			return thumbTestBlue
		})
		for _, tc := range []struct{ name, body string }{
			{"wide.png", thumbTestPNG(t, wide)}, {"wide.jpg", thumbTestJPEG(t, wide)},
		} {
			id := thumbTestUpload(t, h, owner, tc.name, tc.body)
			for _, round := range []string{"made now", "made before"} {
				rec := thumbTestGet(t, h, owner, id)
				if rec.Code != 200 {
					t.Fatalf("%s, %s: want 200, got %d (%s)", tc.name, round, rec.Code, rec.Body.String())
				}
				apiWantHeaders(t, rec, map[string]string{
					"Content-Type":            "image/jpeg",
					"Content-Disposition":     "inline",
					"Content-Security-Policy": "sandbox",
					"X-Content-Type-Options":  "nosniff",
					"Cache-Control":           "private, no-cache",
					"ETag":                    `"thumbnail-1-` + id + `"`,
				})
				m, err := jpeg.Decode(rec.Body)
				if err != nil {
					t.Fatal(err)
				}
				if m.Bounds() != image.Rect(0, 0, 132, 132) {
					t.Fatalf("%s: got %v", tc.name, m.Bounds())
				}
				thumbTestWantColor(t, tc.name, m, 4, 20, thumbTestRed)
				thumbTestWantColor(t, tc.name, m, 127, 20, thumbTestRed)
				thumbTestWantColor(t, tc.name, m, 66, 110, thumbTestBlue)
			}
			req := httptest.NewRequest("GET", "/api/chat/attachment/"+id+"?size=thumbnail", nil)
			req.Header.Set("Authorization", "Bearer "+owner)
			req.Header.Set("If-None-Match", `"thumbnail-1-`+id+`"`)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
				t.Fatalf("%s, already held: want an empty 304, got %d with %d bytes", tc.name, rec.Code, rec.Body.Len())
			}
		}
	})

	t.Run("a transparent picture stays transparent, and one smaller than a thumbnail keeps its size", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "icon.png", thumbTestPNG(t, thumbTestPicture(40, 40, func(x, _ int) color.NRGBA {
			if x < 20 {
				return thumbTestClear
			}
			return thumbTestRed
		})))
		rec := thumbTestGet(t, h, owner, id)
		if got := rec.Header().Get("Content-Type"); got != "image/png" {
			t.Fatalf("Content-Type: got %q", got)
		}
		m, err := png.Decode(rec.Body)
		if err != nil {
			t.Fatal(err)
		}
		if m.Bounds() != image.Rect(0, 0, 40, 40) {
			t.Fatalf("got %v", m.Bounds())
		}
		thumbTestWantColor(t, "left", m, 5, 20, thumbTestClear)
		thumbTestWantColor(t, "right", m, 35, 20, thumbTestRed)
	})

	t.Run("an animation gives its first frame", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		frame := func(c color.NRGBA) *image.Paletted {
			return image.NewPaletted(image.Rect(0, 0, 50, 50), color.Palette{c})
		}
		var b bytes.Buffer
		if err := gif.EncodeAll(&b, &gif.GIF{
			Image: []*image.Paletted{frame(thumbTestRed), frame(thumbTestBlue)}, Delay: []int{10, 10},
		}); err != nil {
			t.Fatal(err)
		}
		m, err := jpeg.Decode(thumbTestGet(t, h, owner, thumbTestUpload(t, h, owner, "loop.gif", b.String())).Body)
		if err != nil {
			t.Fatal(err)
		}
		thumbTestWantColor(t, "first frame", m, 25, 25, thumbTestRed)
	})

	t.Run("a photo is turned the way its camera says", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		// Stored: red top left, blue top right, green below.
		stored := thumbTestJPEG(t, thumbTestPicture(200, 200, func(x, y int) color.NRGBA {
			switch {
			case y >= 100:
				return thumbTestGreen
			case x < 100:
				return thumbTestRed
			}
			return thumbTestBlue
		}))
		type corners struct{ topLeft, topRight, bottomLeft, bottomRight color.NRGBA }
		for orientation, want := range map[byte]corners{
			1: {thumbTestRed, thumbTestBlue, thumbTestGreen, thumbTestGreen},
			2: {thumbTestBlue, thumbTestRed, thumbTestGreen, thumbTestGreen},
			3: {thumbTestGreen, thumbTestGreen, thumbTestBlue, thumbTestRed},
			4: {thumbTestGreen, thumbTestGreen, thumbTestRed, thumbTestBlue},
			5: {thumbTestRed, thumbTestGreen, thumbTestBlue, thumbTestGreen},
			6: {thumbTestGreen, thumbTestRed, thumbTestGreen, thumbTestBlue},
			7: {thumbTestGreen, thumbTestBlue, thumbTestGreen, thumbTestRed},
			8: {thumbTestBlue, thumbTestGreen, thumbTestRed, thumbTestGreen},
		} {
			id := thumbTestUpload(t, h, owner, "photo.jpg", thumbTestTurned(stored, orientation))
			m, err := jpeg.Decode(thumbTestGet(t, h, owner, id).Body)
			if err != nil {
				t.Fatal(err)
			}
			what := "orientation " + string('0'+rune(orientation))
			thumbTestWantColor(t, what, m, 20, 20, want.topLeft)
			thumbTestWantColor(t, what, m, 110, 20, want.topRight)
			thumbTestWantColor(t, what, m, 20, 110, want.bottomLeft)
			thumbTestWantColor(t, what, m, 110, 110, want.bottomRight)
		}
	})

	t.Run("a file no thumbnail can be made of is answered whole", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		for _, tc := range []struct{ name, body, wantType string }{
			{"broken.png", apiTestPNGBytes, "image/png"},
			{"empty-first-frame.gif", "GIF89a\x08\x00\x08\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff" +
				",\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x01\x2c\x00;", "image/gif"},
			{"photo.webp", "RIFF\x04\x00\x00\x00WEBPfake", "image/webp"},
			{"icon.svg", "<svg/>", "image/svg+xml"},
			{"notes.md", "# notes", "text/markdown; charset=utf-8"},
		} {
			id := thumbTestUpload(t, h, owner, tc.name, tc.body)
			rec := thumbTestGet(t, h, owner, id)
			if rec.Code != 200 || rec.Body.String() != tc.body {
				t.Fatalf("%s: want 200 with the whole file, got %d %q", tc.name, rec.Code, rec.Body.String())
			}
			apiWantHeaders(t, rec, map[string]string{
				"Content-Type":            tc.wantType,
				"Content-Disposition":     `inline; filename="` + tc.name + `"; filename*=UTF-8''` + tc.name,
				"Content-Security-Policy": "sandbox",
				"X-Content-Type-Options":  "nosniff",
				"Cache-Control":           "private, no-cache",
				"ETag":                    "",
			})
		}
	})

	t.Run("a picture that takes too much memory to decode is answered whole, judged by its format", func(t *testing.T) {
		deep := image.NewNRGBA64(image.Rect(0, 0, 64, 64))
		plain := thumbTestPicture(64, 64, thumbTestPlain(thumbTestRed))
		progressive := thumbTestProgressive(t)
		const pngSignature, emptyChunk = 8, "\x00\x00\x00\x00prVt"
		private := thumbTestPNG(t, plain)
		private = private[:pngSignature] + string(binary.BigEndian.AppendUint32([]byte(emptyChunk), crc32.ChecksumIEEE([]byte("prVt")))) +
			private[pngSignature:]
		var still bytes.Buffer
		if err := gif.Encode(&still, plain, nil); err != nil {
			t.Fatal(err)
		}
		const pixels = 64 * 64
		for _, tc := range []struct {
			name, body string
			perPixel   float64
		}{
			{"8-bit.png", thumbTestPNG(t, plain), 4},
			{"16-bit.png", thumbTestPNG(t, deep), 8},
			{"grey.png", thumbTestPNG(t, image.NewGray(plain.Rect)), 4},
			{"16-bit-grey.png", thumbTestPNG(t, image.NewGray16(plain.Rect)), 8},
			{"interlaced.png", thumbTestInterlaced(t), 8},
			{"baseline.jpg", thumbTestJPEG(t, plain), 1.5 + 4},
			{"progressive.jpg", progressive, 7.5 + 4},
			{"stray-restart-marker.jpg", progressive[:2] + "\xff\xd0" + progressive[2:], 7.5 + 4},
			{"stray-escaped-byte.jpg", progressive[:2] + "\xff\x00" + progressive[2:], 7.5 + 4},
			{"header-not-first.png", private, 8},
			{"picture.gif", still.String(), 2},
		} {
			for _, limit := range []struct {
				bytes     float64
				wantWhole bool
			}{{pixels * tc.perPixel, false}, {pixels*tc.perPixel - 1, true}} {
				_, h, d, owner := newAPITestServer(t)
				d.thumbnails.decodeMaxBytes = limit.bytes
				rec := thumbTestGet(t, h, owner, thumbTestUpload(t, h, owner, tc.name, tc.body))
				if whole := rec.Body.String() == tc.body; rec.Code != 200 || whole != limit.wantWhole {
					t.Fatalf("%s with %v bytes: want the whole file %v, got %d and %v", tc.name, limit.bytes, limit.wantWhole, rec.Code, whole)
				}
			}
		}
	})

	t.Run("it needs the same credential as the file: none is 401, the file's share link opens it, another file's does not", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		body := thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed)))
		id, other := thumbTestUpload(t, h, owner, "a.png", body), thumbTestUpload(t, h, owner, "b.png", body)
		if rec := thumbTestGet(t, h, "", id); rec.Code != 401 {
			t.Fatalf("no credential: want 401, got %d", rec.Code)
		}
		_, link := apiJSON(t, h, "GET", "/api/chat/attachments/"+id+"/share-link", owner, "")
		sig := link["url"].(string)[len("/api/chat/attachment/"+id):]
		if rec := apiRequest(t, h, "GET", "/api/chat/attachment/"+id+sig+"&size=thumbnail", "", ""); rec.Code != 200 {
			t.Fatalf("its share link: want 200, got %d", rec.Code)
		}
		if rec := apiRequest(t, h, "GET", "/api/chat/attachment/"+other+sig+"&size=thumbnail", "", ""); rec.Code != 401 {
			t.Fatalf("another file's share link: want 401, got %d", rec.Code)
		}
	})

	t.Run("a deleted file has no thumbnail, and has one again when it is restored", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		dalPutChats(t, d, dalChatWithAtts("c-1", "ann", "bob", 100, dalAttRef(id, "image/png", "a.png")))
		first := thumbTestGet(t, h, owner, id).Body.String()
		thumbTestWantKept(t, d, "looked at", id+".thumbnail-1")
		if status, got := apiJSON(t, h, "POST", "/api/attachments/delete", owner, `{"ids":["`+id+`"]}`); status != 200 {
			t.Fatalf("delete: %d %v", status, got)
		}
		thumbTestWantKept(t, d, "deleted")
		// An older release deletes the file and leaves this.
		if err := d.PutChatAttachment(ChatAttachment{ID: id + ".thumbnail-1", Mime: "image/jpeg", Data: []byte(first)}); err != nil {
			t.Fatal(err)
		}
		wantStatus, want := apiJSON(t, h, "GET", "/api/chat/attachment/"+id, owner, "")
		status, got := apiJSON(t, h, "GET", "/api/chat/attachment/"+id+"?size=thumbnail", owner, "")
		if wantStatus != 404 || status != 404 {
			t.Fatalf("want 404 for the file and its thumbnail, got %d and %d", wantStatus, status)
		}
		apiWantValue(t, "the answer", any(got), any(want))
		if status, got := apiJSON(t, h, "POST", "/api/attachments/restore", owner, `{"ids":["`+id+`"]}`); status != 200 {
			t.Fatalf("restore: %d %v", status, got)
		}
		if rec := thumbTestGet(t, h, owner, id); rec.Code != 200 || rec.Body.String() != first {
			t.Fatalf("restored: want the thumbnail again, got %d with %d bytes", rec.Code, rec.Body.Len())
		}
	})

	t.Run("a file deleted while its thumbnail waits for its turn has none", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		d.thumbnails.turn <- struct{}{}
		answer := make(chan *httptest.ResponseRecorder)
		go func() { answer <- apiRequest(t, h, "GET", "/api/chat/attachment/"+id+"?size=thumbnail", owner, "") }()
		time.Sleep(100 * time.Millisecond)
		if status, got := apiJSON(t, h, "POST", "/api/attachments/delete", owner, `{"ids":["`+id+`"]}`); status != 200 {
			t.Fatalf("delete: %d %v", status, got)
		}
		dalPutBlobs(t, d, id+".thumbnail-1")
		<-d.thumbnails.turn
		if rec := <-answer; rec.Code != 404 {
			t.Fatalf("want 404, got %d", rec.Code)
		}
	})

	t.Run("a file deleted while its thumbnail is made has none", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		// Keeping the thumbnail waits for this transaction.
		tx, err := d.attachments.w.Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		answer := make(chan *httptest.ResponseRecorder)
		go func() { answer <- apiRequest(t, h, "GET", "/api/chat/attachment/"+id+"?size=thumbnail", owner, "") }()
		time.Sleep(300 * time.Millisecond)
		if _, err := tx.Exec(`UPDATE attachment SET deleted_ts = 1 WHERE id = ?`, id); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		if rec := <-answer; rec.Code != 404 {
			t.Fatalf("want 404, got %d", rec.Code)
		}
		thumbTestWantKept(t, d, "afterwards")
	})

	t.Run("a kept thumbnail is answered, not made again, also to a reader who waited while it was made", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		d.thumbnails.turn <- struct{}{}
		answer := make(chan *httptest.ResponseRecorder)
		go func() { answer <- apiRequest(t, h, "GET", "/api/chat/attachment/"+id+"?size=thumbnail", owner, "") }()
		time.Sleep(100 * time.Millisecond)
		if err := d.attachments.keepThumbnail(id, []byte("made before")); err != nil {
			t.Fatal(err)
		}
		<-d.thumbnails.turn
		for _, rec := range []*httptest.ResponseRecorder{<-answer, thumbTestGet(t, h, owner, id)} {
			if rec.Code != 200 || rec.Body.String() != "made before" {
				t.Fatalf("want the kept one, got %d with %d bytes", rec.Code, rec.Body.Len())
			}
		}
		d.thumbnails.turn <- struct{}{}
		ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
		defer stop()
		if kept, _, err := d.attachmentThumbnail(ctx, id); err != nil || string(kept) != "made before" {
			t.Fatalf("while another is being made: got %q, %v", kept, err)
		}
	})

	t.Run("a reader who left does not wait for a turn", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		d.thumbnails.turn <- struct{}{}
		ctx, leave := context.WithCancel(t.Context())
		leave()
		left := make(chan error, 1)
		go func() {
			_, _, err := d.attachmentThumbnail(ctx, id)
			left <- err
		}()
		select {
		case err := <-left:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("got %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("still waiting")
		}
	})

	t.Run("looking at the list does not count as using the file", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		for _, tc := range []struct{ name, body string }{
			{"a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed)))}, {"broken.png", apiTestPNGBytes}, {"notes.md", "# notes"},
		} {
			id := thumbTestUpload(t, h, owner, tc.name, tc.body)
			thumbTestGet(t, h, owner, id)
			if got := attTestLastUsed(t, d, id); got.Valid {
				t.Fatalf("%s: want no record of use, got %v", tc.name, got)
			}
		}
	})

	t.Run("it is not an attachment: opening, sharing, sending, pinning and deleting its own id are all not found", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		file := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		thumbTestGet(t, h, owner, file)
		id := file + ".thumbnail-1"
		thumbTestWantKept(t, d, "looked at", id)
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)
		for _, tc := range []struct {
			what, method, path, body string
			status                   int
		}{
			{"open", "GET", "/api/chat/attachment/%s", "", 404},
			{"its thumbnail", "GET", "/api/chat/attachment/%s?size=thumbnail", "", 404},
			{"share", "GET", "/api/chat/attachments/%s/share-link", "", 404},
			{"where it appears", "POST", "/api/attachments/uses", `{"ids":["%s"]}`, 200},
			{"send", "POST", "/api/chat", `{"to":"kip","body":"x","attachments":[{"id":"%s"}]}`, 400},
			{"pin", "POST", "/api/tasks/T-1/artifact", `{"attachment_id":"%s","kind":"file","name":"x"}`, 400},
			{"delete", "POST", "/api/attachments/delete", `{"ids":["%s"]}`, 404},
		} {
			ask := func(id string) (int, string) {
				rec := apiRequest(t, h, tc.method, strings.ReplaceAll(tc.path, "%s", id), owner, strings.ReplaceAll(tc.body, "%s", id))
				return rec.Code, strings.ReplaceAll(rec.Body.String(), id, "ID")
			}
			gotStatus, got := ask(id)
			wantStatus, want := ask("att-none")
			if gotStatus != tc.status || gotStatus != wantStatus || got != want {
				t.Errorf("%s: want the answer for an unknown id, %d (%d) %s, got %d %s", tc.what, tc.status, wantStatus, want, gotStatus, got)
			}
		}
		thumbTestWantKept(t, d, "afterwards", id)
	})

	t.Run("a thumbnail that cannot be kept is still answered", func(t *testing.T) {
		_, h, d, owner := newAPITestServer(t)
		if _, err := d.attachments.w.Exec(`CREATE TRIGGER full BEFORE INSERT ON attachment WHEN NEW.id LIKE '%.thumbnail-%'
			BEGIN SELECT RAISE(ABORT, 'disk full'); END`); err != nil {
			t.Fatal(err)
		}
		id := thumbTestUpload(t, h, owner, "a.png", thumbTestPNG(t, thumbTestPicture(200, 200, thumbTestPlain(thumbTestRed))))
		rec := thumbTestGet(t, h, owner, id)
		if got := rec.Header().Get("Content-Type"); rec.Code != 200 || got != "image/jpeg" {
			t.Fatalf("want 200 and a JPEG, got %d and %q", rec.Code, got)
		}
	})

	t.Run("another size is refused, and an unknown id is not found", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		id := thumbTestUpload(t, h, owner, "a.png", apiTestPNGBytes)
		status, got := apiJSON(t, h, "GET", "/api/chat/attachment/"+id+"?size=large", owner, "")
		if status != 422 || got["error"].(map[string]any)["message"] != `size must be thumbnail (got "large")` {
			t.Fatalf("got %d %v", status, got)
		}
		if rec := thumbTestGet(t, h, owner, "att-none"); rec.Code != 404 {
			t.Fatalf("unknown id: want 404, got %d", rec.Code)
		}
	})
}

func TestKeepThumbnail(t *testing.T) {
	d, _ := attTestNew(t)
	dalPutBlobs(t, d, "att-here", "att-marked", "att-deleted")
	attTestDelete(t, d, "att-marked")
	if _, err := d.DeleteAttachments([]string{"att-deleted"}, "owner", 1); err != nil {
		t.Fatal(err)
	}
	// What an older release moves in again from a restored backup.
	dalPutBlobs(t, d, "att-deleted")
	attTestPutLegacy(t, d, ChatAttachment{ID: "att-not-moved-yet", Mime: "image/png", Data: []byte("x")})
	for _, id := range []string{"att-here", "att-here", "att-marked", "att-deleted", "att-not-moved-yet", "att-none"} {
		if err := d.attachments.keepThumbnail(id, []byte("x")); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
	thumbTestWantKept(t, d, "after asking for all", "att-here.thumbnail-1")
}

func TestDeletingAnAttachmentDeletesItsThumbnails(t *testing.T) {
	put := func(t *testing.T) (*DAL, string) {
		d, path := attTestNew(t)
		dalPutBlobs(t, d, "att-a", "att-a.thumbnail-1", "att-a1", "att-a1.thumbnail-1", "att-a1.thumbnail-20",
			"att-a10", "att-a10.thumbnail-1")
		return d, path
	}
	wantRest := func(t *testing.T, d *DAL) {
		t.Helper()
		thumbTestWantKept(t, d, "left", "att-a.thumbnail-1", "att-a10.thumbnail-1")
		for _, id := range []string{"att-a", "att-a10"} {
			if attTestGet(t, d, id) == nil {
				t.Fatalf("%s is gone", id)
			}
		}
	}

	t.Run("by a person", func(t *testing.T) {
		d, _ := put(t)
		if _, err := d.DeleteAttachments([]string{"att-a1"}, "owner", 1); err != nil {
			t.Fatal(err)
		}
		wantRest(t, d)
	})

	t.Run("because nothing uses it", func(t *testing.T) {
		d, _ := put(t)
		attTestDelete(t, d, "att-a1")
		wantRest(t, d)
	})

	for what, query := range map[string]string{
		"recorded": `INSERT INTO attachment_deletion (id, mime, size, sha256, deleted_by, deleted_ts)
			SELECT id, mime, size, sha256, 'owner', 1 FROM attachment WHERE id = 'att-a1'`,
		"marked": `UPDATE attachment SET deleted_ts = 1 WHERE id = 'att-a1'`,
		"purged": `DELETE FROM attachment WHERE id = 'att-a1'`,
	} {
		t.Run("by an older release that left them, at the next upkeep: "+what, func(t *testing.T) {
			d, path := put(t)
			if _, err := d.attachments.w.Exec(query); err != nil {
				t.Fatal(err)
			}
			d.attachmentUpkeepTick(path, time.Now())
			wantRest(t, d)
		})
	}

	t.Run("a thumbnail's own id deletes nothing", func(t *testing.T) {
		d, _ := put(t)
		attTestDelete(t, d, "att-a1.thumbnail-1")
		thumbTestWantKept(t, d, "left", "att-a.thumbnail-1", "att-a1.thumbnail-1", "att-a1.thumbnail-20", "att-a10.thumbnail-1")
		var marked int
		if err := d.attachments.r.QueryRow(`SELECT COUNT(*) FROM attachment WHERE deleted_ts IS NOT NULL`).Scan(&marked); err != nil || marked != 0 {
			t.Fatalf("marked %d, %v", marked, err)
		}
	})
}
