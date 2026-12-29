package main

// attachment_thumbnail.go — the small pictures of the file list. One is made
// when it is first asked for and kept in the attachments' own file, as a row
// whose id is made from the attachment's. It is not an attachment: every reader
// of attachments answers "not found" for such an id, and whatever deletes an
// attachment deletes its thumbnails in the same transaction. What an older
// release leaves behind, sweepThumbnails deletes.

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"log"
	"net/http"
	"strings"
	"time"
)

const (
	thumbnailSize = "thumbnail"

	// The list draws 44 CSS px; a phone screen has three pixels to each.
	thumbnailSide    = 132
	thumbnailQuality = 80
	// Enough samples for one thumbnail pixel, however large the picture is.
	thumbnailSamplesPerSide = 16

	// What decoding one picture may take. A larger one is sent as it is.
	thumbnailDecodeMaxBytes = 300 << 20

	thumbnailIDMark = ".thumbnail-"
	// Raise it when thumbnails are made differently: the old ones are then
	// never read again.
	thumbnailVersion = "1"
)

type thumbnailMaker struct {
	// One at a time: a decoded picture takes up to decodeMaxBytes.
	turn           chan struct{}
	decodeMaxBytes float64
}

func newThumbnailMaker() *thumbnailMaker {
	return &thumbnailMaker{turn: make(chan struct{}, 1), decodeMaxBytes: thumbnailDecodeMaxBytes}
}

func thumbnailIDOf(attachmentID string) string {
	return attachmentID + thumbnailIDMark + thumbnailVersion
}

func isThumbnailID(id string) bool {
	return strings.Contains(id, thumbnailIDMark)
}

// attachmentForList is GetChatAttachment for a reader who only scrolls past the
// file, which does not count as a use of it.
func (d *DAL) attachmentForList(id string) (a *ChatAttachment, err error) {
	err = d.readAttachment(id, func(s *attachmentStore, _ storedAttachmentState) (err error) {
		a, err = scanChatAttachment(s.r.QueryRow(`
			SELECT a.id, a.mime, a.filename, c.data
			  FROM attachment a JOIN attachment_content c ON c.id = a.id
			 WHERE a.id = ?`, id))
		return err
	}, func() (found bool, err error) {
		a, err = legacyAttachmentOn(d.rdb, id)
		return a != nil, err
	})
	return a, err
}

// attachmentThumbnail answers the thumbnail, or the whole attachment when none
// can be made of it, or neither when the attachment is deleted or unknown.
// ⚠️ It asks for the attachment first every time: an older release deletes an
// attachment and leaves its thumbnail.
func (d *DAL) attachmentThumbnail(ctx context.Context, id string) (thumbnail []byte, original *ChatAttachment, err error) {
	head, thumbnail, err := d.keptThumbnail(id)
	if err != nil || head == nil || thumbnail != nil {
		return thumbnail, nil, err
	}
	if !isImageMime(effectiveAttachmentMime(head.Mime, attachmentFilename(*head))) {
		original, err = d.attachmentForList(id)
		return nil, original, err
	}
	select {
	case d.thumbnails.turn <- struct{}{}:
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
	defer func() { <-d.thumbnails.turn }()
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	// Someone ahead in the queue may have made it.
	if head, thumbnail, err = d.keptThumbnail(id); err != nil || head == nil || thumbnail != nil {
		return thumbnail, nil, err
	}
	original, err = d.attachmentForList(id)
	if err != nil || original == nil {
		return nil, nil, err
	}
	thumbnail, err = makeThumbnail(original.Data, d.thumbnails.decodeMaxBytes)
	if err != nil {
		return nil, original, nil
	}
	if err := d.attachments.keepThumbnail(id, thumbnail); err != nil {
		log.Printf("[attachments] could not keep the thumbnail of %s: %v", id, err)
	}
	// It may have been deleted while the thumbnail was made.
	if head, err := d.GetTaskArtifactBlob(id); err != nil || head == nil {
		return nil, nil, err
	}
	return thumbnail, nil, nil
}

// keptThumbnail answers no head when the attachment is deleted or unknown, and
// no thumbnail when none is kept yet.
func (d *DAL) keptThumbnail(id string) (head *ChatAttachment, thumbnail []byte, err error) {
	head, err = d.GetTaskArtifactBlob(id)
	if err != nil || head == nil {
		return nil, nil, err
	}
	err = d.attachments.r.QueryRow(`SELECT data FROM attachment_content WHERE id = ?`, thumbnailIDOf(id)).Scan(&thumbnail)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return head, thumbnail, err
}

// keepThumbnail keeps nothing for an attachment that was deleted meanwhile, or
// that attachment_move.go has not moved into this file yet.
func (s *attachmentStore) keepThumbnail(attachmentID string, thumbnail []byte) error {
	tx, err := s.w.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var here bool
	if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM attachment WHERE id = ?1 AND deleted_ts IS NULL)
		AND NOT EXISTS (SELECT 1 FROM attachment_deletion WHERE id = ?1)`, attachmentID).Scan(&here); err != nil || !here {
		return err
	}
	now := nowSecs()
	if err := storeAttachment(tx, ChatAttachment{
		ID: thumbnailIDOf(attachmentID), Mime: http.DetectContentType(thumbnail), Data: thumbnail,
	}, &now); err != nil {
		return err
	}
	return tx.Commit()
}

// deleteThumbnailsOn deletes those of every version. The two bounds are a
// prefix search that the primary key answers: '.' follows '-'.
func deleteThumbnailsOn(att sqlExecer, attachmentID string) error {
	return execEach(att, attachmentID,
		`DELETE FROM attachment_content WHERE id > ?1 || '.thumbnail-' AND id < ?1 || '.thumbnail.'`,
		`DELETE FROM attachment WHERE id > ?1 || '.thumbnail-' AND id < ?1 || '.thumbnail.'`)
}

// sweepThumbnails deletes the thumbnails of attachments that are gone: an older
// release deletes an attachment and leaves its thumbnail.
func (s *attachmentStore) sweepThumbnails() error {
	if s.unavailable != nil {
		return s.unavailable
	}
	orphans, err := idsOf(s.r.Query(`SELECT id FROM attachment t WHERE instr(id, '.thumbnail-') > 0
		AND NOT EXISTS (SELECT 1 FROM attachment WHERE id = substr(t.id, 1, instr(t.id, '.thumbnail-') - 1))`))
	if err != nil {
		return err
	}
	for _, id := range orphans {
		if err := s.purge(id); err != nil {
			return err
		}
	}
	return nil
}

func (s *apiServer) serveAttachmentThumbnail(w http.ResponseWriter, r *http.Request, id string) {
	thumbnail, original, err := s.dal.attachmentThumbnail(r.Context(), id)
	if err != nil {
		if r.Context().Err() == nil {
			internalError(w, err)
		}
		return
	}
	if thumbnail == nil && original == nil {
		s.writeAttachmentNotFound(w, id)
		return
	}
	// Ask again each time: a deleted file must not come out of a cache.
	w.Header().Set("Cache-Control", "private, no-cache")
	if original != nil {
		s.serveAttachment(w, r, *original)
		return
	}
	w.Header().Set("ETag", `"thumbnail-`+thumbnailVersion+`-`+id+`"`)
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", http.DetectContentType(thumbnail))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(thumbnail))
}

var errNoThumbnail = errors.New("no thumbnail can be made of this file")

// makeThumbnail cuts the square out of the middle, as the list does with a whole
// picture. Of an animation it takes the first frame.
func makeThumbnail(data []byte, decodeMaxBytes float64) ([]byte, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	turned := 1
	perPixel := bytesPerPixel(cfg.ColorModel)
	var decode func() (image.Image, error)
	switch format {
	case "png":
		if pngMayBeInterlaced(data) {
			perPixel *= 2
		}
		decode = func() (image.Image, error) { return png.Decode(bytes.NewReader(data)) }
	case "gif":
		// An interlaced frame is put in order in a second copy.
		perPixel *= 2
		decode = func() (image.Image, error) { return gif.Decode(bytes.NewReader(data)) }
	case "jpeg":
		h := readJPEGHeader(data)
		turned = h.orientation
		perPixel = h.bytesPerPixel
		decode = func() (image.Image, error) { return jpeg.Decode(bytes.NewReader(data)) }
	default:
		return nil, errNoThumbnail
	}
	if cfg.Width <= 0 || cfg.Height <= 0 ||
		float64(cfg.Width)*float64(cfg.Height)*perPixel > decodeMaxBytes {
		return nil, errNoThumbnail
	}
	src, err := decode()
	if err != nil {
		return nil, err
	}
	// The first frame of a GIF has a size of its own.
	if src.Bounds().Empty() {
		return nil, errNoThumbnail
	}
	out := turnUpright(middleSquare(src), turned)
	var buf bytes.Buffer
	if out.Opaque() {
		err = jpeg.Encode(&buf, out, &jpeg.Options{Quality: thumbnailQuality})
	} else {
		err = png.Encode(&buf, out)
	}
	return buf.Bytes(), err
}

// pngMayBeInterlaced: Go also reads a PNG whose IHDR is not the first chunk.
func pngMayBeInterlaced(data []byte) bool {
	const typeOffset, interlaceOffset = 12, 28
	return string(data[typeOffset:typeOffset+4]) != "IHDR" || data[interlaceOffset] != 0
}

// bytesPerPixel counts grey as colour: a grey PNG with a transparent shade is
// decoded to four channels, and its colour model does not say so.
func bytesPerPixel(m color.Model) float64 {
	switch m {
	case color.Gray16Model, color.RGBA64Model, color.NRGBA64Model:
		return 8
	}
	if _, ok := m.(color.Palette); ok {
		return 1
	}
	return 4
}

func middleSquare(src image.Image) *image.RGBA {
	b := src.Bounds()
	n := min(b.Dx(), b.Dy())
	side := min(n, thumbnailSide)
	left, top := b.Min.X+(b.Dx()-n)/2, b.Min.Y+(b.Dy()-n)/2
	step := max(1, n/side/thumbnailSamplesPerSide)
	out := image.NewRGBA(image.Rect(0, 0, side, side))
	for y := range side {
		for x := range side {
			var r, g, bl, a, count uint64
			for sy := top + y*n/side; sy < top+(y+1)*n/side; sy += step {
				for sx := left + x*n/side; sx < left+(x+1)*n/side; sx += step {
					sr, sg, sb, sa := src.At(sx, sy).RGBA()
					r, g, bl, a, count = r+uint64(sr), g+uint64(sg), bl+uint64(sb), a+uint64(sa), count+1
				}
			}
			out.Set(x, y, color.RGBA64{
				R: uint16(r / count), G: uint16(g / count), B: uint16(bl / count), A: uint16(a / count)})
		}
	}
	return out
}

// turnUpright undoes an EXIF orientation, 1 to 8, on a square picture.
func turnUpright(src *image.RGBA, orientation int) *image.RGBA {
	if orientation <= 1 || orientation > 8 {
		return src
	}
	last := src.Bounds().Dx() - 1
	out := image.NewRGBA(src.Bounds())
	for y := 0; y <= last; y++ {
		for x := 0; x <= last; x++ {
			sx, sy := x, y
			switch orientation {
			case 2:
				sx = last - x
			case 3:
				sx, sy = last-x, last-y
			case 4:
				sy = last - y
			case 5:
				sx, sy = y, x
			case 6:
				sx, sy = y, last-x
			case 7:
				sx, sy = last-y, last-x
			case 8:
				sx, sy = last-y, x
			}
			out.SetRGBA(x, y, src.RGBAAt(sx, sy))
		}
	}
	return out
}

type jpegHeader struct {
	orientation   int
	bytesPerPixel float64
}

// readJPEGHeader finds the markers where Go's decoder finds them. ⚠️ Reading one
// differently lets a file pass for a smaller picture than Go then decodes.
func readJPEGHeader(data []byte) jpegHeader {
	const (
		sof0, sof1, sof2 = 0xC0, 0xC1, 0xC2
		rst0, rst7       = 0xD0, 0xD7
		endOfImage       = 0xD9
		startOfScan      = 0xDA
		app1             = 0xE1
	)
	h := jpegHeader{orientation: 1, bytesPerPixel: jpegWorstBytesPerPixel}
	for i := 2; ; {
		for i < len(data) && data[i] != 0xFF {
			i++
		}
		for i < len(data) && data[i] == 0xFF {
			i++
		}
		if i >= len(data) {
			return h
		}
		marker := data[i]
		i++
		if marker == 0 || rst0 <= marker && marker <= rst7 {
			continue
		}
		if marker == endOfImage || marker == startOfScan || i+2 > len(data) {
			return h
		}
		end := i + int(binary.BigEndian.Uint16(data[i:]))
		if end < i+2 || end > len(data) {
			return h
		}
		segment := data[i+2 : end]
		switch marker {
		case app1:
			if o := exifOrientation(segment); o != 0 {
				h.orientation = o
			}
		case sof0, sof1, sof2:
			h.bytesPerPixel = jpegBytesPerPixel(segment, marker == sof2)
		}
		i = end
	}
}

const (
	// Go turns a picture that is not YCbCr into a second one at the end. Counted
	// for every picture: the marker that says so can come after the last scan.
	jpegConvertedBytes = 4
	// Four progressive components, none of them reduced.
	jpegWorstBytesPerPixel = 4*5 + jpegConvertedBytes
)

// jpegBytesPerPixel reads a start-of-frame segment: how many samples each
// component has for one pixel. A progressive picture also keeps a coefficient
// of four bytes for every sample until its last scan.
func jpegBytesPerPixel(frame []byte, progressive bool) float64 {
	const firstComponent, componentLen = 6, 3
	samples, largest := 0, 0
	for i := firstComponent; i+componentLen <= len(frame); i += componentLen {
		n := int(frame[i+1]>>4) * int(frame[i+1]&0x0F)
		samples += n
		largest = max(largest, n)
	}
	if largest == 0 {
		return jpegWorstBytesPerPixel
	}
	perPixel := float64(samples) / float64(largest)
	if progressive {
		perPixel *= 5
	}
	return perPixel + jpegConvertedBytes
}

// exifOrientation is 0 when the segment does not say.
func exifOrientation(segment []byte) int {
	const orientationTag, entryLen = 0x0112, 12
	tiff, ok := bytes.CutPrefix(segment, []byte("Exif\x00\x00"))
	if !ok || len(tiff) < 8 {
		return 0
	}
	var order binary.ByteOrder = binary.BigEndian
	if string(tiff[:2]) == "II" {
		order = binary.LittleEndian
	}
	at := int64(order.Uint32(tiff[4:]))
	if at+2 > int64(len(tiff)) {
		return 0
	}
	entries := tiff[at+2:]
	for range order.Uint16(tiff[at:]) {
		if len(entries) < entryLen {
			return 0
		}
		if order.Uint16(entries) == orientationTag {
			return int(order.Uint16(entries[8:]))
		}
		entries = entries[entryLen:]
	}
	return 0
}
