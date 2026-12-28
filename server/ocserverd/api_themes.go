package main

// Admissibility is validateThemeBundle (theme_bundle.go), shared with the
// settings array write — never a second copy here. The two set-level rules
// (the cap, id uniqueness) are answered against the TABLE.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

var themeBundleRequiredFields = []string{"id", "name", "colors"}

// The strict decoder refuses unknown keys; `logo` is a retired key that older
// theme files carry, so it is decoded here and thrown away.
type themeBundleInput struct {
	ThemeBundleDTO
	Logo json.RawMessage `json:"logo"`
}

// Returns {id, name} only, never bundles (owner ruling 2026-08-18): bundles
// embed their images (four themes measured 1.59 MB). ListCustomThemes still
// reads whole bundles on purpose: extracting the name in SQL would make
// SQLite's json_extract a second opinion beside Go's decoder, and the two do
// not agree on every input.
func (s *apiServer) HandleListThemesApiThemesGet(w http.ResponseWriter, r *http.Request) {
	rows, err := s.dal.ListCustomThemes()
	if err != nil {
		internalError(w, err)
		return
	}
	out := make([]themeListItemDTO, 0, len(rows))
	for _, row := range rows {
		var item struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		}
		if err := json.Unmarshal([]byte(row.Bundle), &item); err != nil {
			internalError(w, fmt.Errorf("stored theme %s is not a decodable bundle: %w",
				strconv.Quote(row.ID), err))
			return
		}
		// Serve the row KEY (what every endpoint addresses the theme by), not
		// the bundle's own id.
		out = append(out, themeListItemDTO{ID: row.ID, Name: item.Name})
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) HandleGetThemeApiThemesThemeIdGet(w http.ResponseWriter, r *http.Request, themeID string) {
	row, err := s.dal.GetCustomTheme(themeID)
	if err != nil {
		internalError(w, err)
		return
	}
	if row == nil {
		writeError(w, http.StatusNotFound, "theme '"+themeID+"' not found")
		return
	}
	b, err := decodeStoredThemeBundle(*row)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, b)
}

// Path id / bundle id agreement is checked in exactly ONE place:
// PutCustomTheme's checkCustomThemeIDMatchesBundle (mapped to 422 below). A
// second check here was proven decorative by a mutant — the stored bytes are
// marshalled from this DTO.
//
// The body is held to the import's themeFileMaxBytes: a bundle written here
// directly must not be larger than one that could be imported.
func (s *apiServer) HandlePutThemeApiThemesThemeIdPut(w http.ResponseWriter, r *http.Request, themeID string) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, themeFileMaxBytes))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge,
				fmt.Sprintf("that bundle is larger than the %d-byte limit for a theme", themeFileMaxBytes))
			return
		}
		writeError(w, http.StatusUnprocessableEntity, "could not read request body")
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	var body themeBundleInput
	if !decodeJSONBodyStrict(w, r, &body, themeBundleRequiredFields...) {
		return
	}
	s.saveThemeBundle(w, themeID, body.ThemeBundleDTO)
}

func (s *apiServer) HandleImportThemeApiThemesImportPost(w http.ResponseWriter, r *http.Request) {
	var body ThemeImportDTO
	if !decodeJSONBodyStrict(w, r, &body, "attachment_id") {
		return
	}
	attID := strings.TrimSpace(body.AttachmentId)
	if isMemberAvatarAttachmentID(attID) {
		writeError(w, http.StatusBadRequest,
			"attachment '"+attID+"' is reserved for a member avatar")
		return
	}
	raw, found, err := s.dal.GetChatAttachmentDataWithin(attID, themeFileMaxBytes)
	if errors.Is(err, ErrChatAttachmentTooLarge) {
		writeError(w, http.StatusUnprocessableEntity,
			fmt.Sprintf("that file is larger than the %d-byte limit for a theme", themeFileMaxBytes))
		return
	}
	if err != nil {
		internalError(w, err)
		return
	}
	if !found {
		writeError(w, http.StatusBadRequest,
			s.attachmentGoneText(attID, "attachment '"+attID+"' not found (upload it first with ocagent upload)"))
		return
	}
	var bundle themeBundleInput
	if _, err := decodeJSONStrict(raw, &bundle, themeBundleRequiredFields...); err != nil {
		writeError(w, http.StatusUnprocessableEntity,
			"that file is not a theme bundle: "+err.Error())
		return
	}
	s.saveThemeBundle(w, bundle.Id, bundle.ThemeBundleDTO)
}

func (s *apiServer) saveThemeBundle(w http.ResponseWriter, themeID string, body ThemeBundleDTO) {
	dropRetiredThemeEntries(&body)
	if err := validateThemeBundle(body, "theme "+strconv.Quote(themeID), nil); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}

	// created reports whether themeID is new, or refuses a new one over the cap.
	created := func() (bool, error) {
		existing, err := s.dal.GetCustomTheme(themeID)
		if err != nil || existing != nil {
			return false, err
		}
		n, err := s.dal.CountCustomThemes()
		if err != nil {
			return false, err
		}
		if n >= maxCustomThemes {
			return false, refuseInTx(http.StatusUnprocessableEntity,
				"at most "+strconv.Itoa(maxCustomThemes)+" custom themes may be saved — delete one first")
		}
		return true, nil
	}
	if _, err := created(); err != nil {
		writeTxError(w, err)
		return
	}

	raw, err := marshalThemeBundle(body)
	if err != nil {
		internalError(w, err)
		return
	}
	var isNew bool
	var stored *CustomTheme
	err = s.dal.inTx(func(*writeTx) error {
		var err error
		if isNew, err = created(); err != nil {
			return err
		}
		if err := s.dal.PutCustomTheme(themeID, raw); err != nil {
			return err
		}
		stored, err = s.dal.GetCustomTheme(themeID)
		if err == nil && stored == nil {
			err = fmt.Errorf("theme %s vanished between the write and the read-back", strconv.Quote(themeID))
		}
		return err
	})
	if errors.Is(err, ErrCustomThemeIDBlank) ||
		errors.Is(err, ErrCustomThemeBundleNotJSON) ||
		errors.Is(err, ErrCustomThemeIDMismatch) {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err != nil {
		writeTxError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, themeWriteReceiptDTO{
		ID:        themeID,
		Created:   isNew,
		OrderIdx:  stored.OrderIdx,
		UpdatedAt: stored.UpdatedAt,
	})
}

func (s *apiServer) HandleDeleteThemeApiThemesThemeIdDelete(w http.ResponseWriter, r *http.Request, themeID string) {
	unlockMu := s.settingsWriteMu.Acquire()
	defer unlockMu()
	reset := s.displayTheme == themeID
	followed := s.displayThemeSet
	var schedule []ThemeScheduleEntryDTO
	var scheduleChanged, setReset bool
	setsUpdated, setsDeleted := []string{}, []string{}
	err := s.dal.inTx(func(tx *writeTx) error {
		deleted, err := deleteCustomThemeOn(tx, themeID)
		if err != nil {
			return err
		}
		if !deleted {
			return refuseInTx(http.StatusNotFound, "theme '"+themeID+"' not found")
		}
		sets, err := listCustomThemeSetsOn(tx)
		if err != nil {
			return err
		}
		schedule = themeScheduleWithout(s.displayThemeSchedule, themeID)
		followedCustom := false
		for _, set := range sets {
			parts := themeScheduleWithout(set.DayParts, themeID)
			if set.Id == followed {
				followedCustom = true
			}
			switch {
			case len(parts) == len(set.DayParts):
				continue
			case len(parts) == 0:
				if _, err := deleteCustomThemeSetOn(tx, set.Id); err != nil {
					return err
				}
				setsDeleted = append(setsDeleted, set.Id)
				if set.Id == followed {
					setReset = true
				}
			default:
				set.DayParts = parts
				if err := putCustomThemeSetOn(tx, set); err != nil {
					return err
				}
				setsUpdated = append(setsUpdated, set.Id)
			}
		}
		scheduleChanged = !sameThemeSchedule(schedule, s.displayThemeSchedule)
		// A built-in set is never followed with entries removed; a followed
		// custom set is reset only when the delete removed the set itself.
		if followed != "" && !followedCustom && scheduleChanged {
			setReset = true
		}
		if reset {
			if err := putSettingOn(tx, settingDisplayTheme, ""); err != nil {
				return err
			}
		}
		if setReset {
			if err := putSettingOn(tx, settingDisplayThemeSet, ""); err != nil {
				return err
			}
		}
		if scheduleChanged {
			return putSettingOn(tx, settingDisplayThemeSchedule, encodeThemeSchedule(schedule))
		}
		return nil
	})
	if err != nil {
		unlockMu()
		writeTxError(w, err)
		return
	}
	s.applySettings(func() {
		if reset {
			s.displayTheme = ""
		}
		if scheduleChanged {
			s.displayThemeSchedule = schedule
		}
		if setReset {
			s.displayThemeSet = ""
		}
	})
	themeSet := s.displayThemeSet
	unlockMu()
	if reset || scheduleChanged || setReset {
		s.publishSettings(requestTrigger(r))
	}

	writeJSON(w, http.StatusOK, themeDeleteResultDTO{
		ID: themeID, Deleted: true, DisplayThemeReset: reset,
		DisplayThemeSchedule: append([]ThemeScheduleEntryDTO{}, schedule...),
		DisplayThemeSet:      themeSet,
		ThemeSetsUpdated:     setsUpdated,
		ThemeSetsDeleted:     setsDeleted,
	})
}

// decodeStoredThemeBundle prunes wording codes this build does not know (a
// theme exported from a build with more message keys must not serve dead
// codes; losing this is silent). Not in the DAL on purpose: the DAL returns
// the ORIGINAL bytes, which is what makes the byte-for-byte migration claim
// provable.
func decodeStoredThemeBundle(row CustomTheme) (ThemeBundleDTO, error) {
	var b ThemeBundleDTO
	if err := json.Unmarshal([]byte(row.Bundle), &b); err != nil {
		return ThemeBundleDTO{}, fmt.Errorf("stored theme %s is not a decodable bundle: %w",
			strconv.Quote(row.ID), err)
	}
	if w := b.Wording; w != nil {
		dropUnknownWordingCodes(*w, "stored theme "+strconv.Quote(row.ID))
	}
	dropRetiredThemeEntries(&b)
	return b, nil
}

func marshalThemeBundle(b ThemeBundleDTO) (string, error) {
	raw, err := json.Marshal(b)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

const displayThemeRefusal = `display_theme must be "", a built-in theme id, or an existing custom theme id`

// displayThemeExistsOn asks the TABLE; never keep a copy of the id set
// elsewhere. The patch asks again inside the transaction that sets the theme,
// under settingsWriteMu, which DELETE /api/themes/{id} also holds while it deletes.
func displayThemeExistsOn(q sqlRowQuerier, theme string) (bool, error) {
	if theme == "" || displayThemeAllowed[theme] {
		return true, nil
	}
	row, err := getCustomThemeOn(q, theme)
	if err != nil {
		return false, err
	}
	return row != nil, nil
}
