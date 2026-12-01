package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"unicode/utf8"
)

// The frontend imports the same file (the mock API serves it), so the two
// never hold separate copies of the built-in sets.
//
//go:embed theme_sets.json
var builtinThemeSetsJSON []byte

var builtinThemeSets = func() []ThemeSetDTO {
	sets, err := decodeThemeSets(builtinThemeSetsJSON)
	if err != nil {
		panic("theme_sets.json: " + err.Error())
	}
	return sets
}()

func decodeThemeSets(raw []byte) ([]ThemeSetDTO, error) {
	var in []ThemeSetDTO
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return nil, err
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, errors.New("more than one JSON value")
	}
	out := make([]ThemeSetDTO, 0, len(in))
	seen := map[string]bool{}
	for _, set := range in {
		canon, err := canonicalThemeSet(set)
		if err != nil {
			return nil, err
		}
		if seen[canon.Id] {
			return nil, fmt.Errorf("theme set id %q appears twice", canon.Id)
		}
		seen[canon.Id] = true
		out = append(out, canon)
	}
	return out, nil
}

// canonicalThemeSet checks a set's shape and sorts its day parts. Whether its
// themes exist is a TABLE question: themeSetRefusalOn.
func canonicalThemeSet(set ThemeSetDTO) (ThemeSetDTO, error) {
	if !themeBundleIDRe.MatchString(set.Id) {
		return ThemeSetDTO{}, fmt.Errorf("theme set id must match ^[a-z0-9][a-z0-9-]{1,63}$ (got %q)", set.Id)
	}
	for _, n := range []struct{ lang, name string }{{"zh", set.Name.Zh}, {"en", set.Name.En}} {
		lang, name := n.lang, n.name
		trimmed := trimThemeName(name)
		if n := utf8.RuneCountInString(trimmed); n < 1 || n > maxThemeNameLen || hasInvisibleNameRune(name) {
			return ThemeSetDTO{}, fmt.Errorf("theme set %q: name.%s must be 1..%d visible characters", set.Id, lang, maxThemeNameLen)
		}
	}
	if len(set.DayParts) < minThemeScheduleEntries || len(set.DayParts) > maxThemeScheduleEntries {
		return ThemeSetDTO{}, fmt.Errorf("theme set %q: day_parts must have %d to %d entries",
			set.Id, minThemeScheduleEntries, maxThemeScheduleEntries)
	}
	parts, err := sortedDayParts(set.DayParts, "day_parts")
	if err != nil {
		return ThemeSetDTO{}, fmt.Errorf("theme set %q: %v", set.Id, err)
	}
	return ThemeSetDTO{
		Id:       set.Id,
		Name:     ThemeSetNameDTO{Zh: trimThemeName(set.Name.Zh), En: trimThemeName(set.Name.En)},
		DayParts: parts,
	}, nil
}

// themeSetRefusalOn is the whole admission rule for a set, built-in or custom:
// "" when it is well-formed and every theme it names exists, else why not.
func themeSetRefusalOn(q sqlRowQuerier, set ThemeSetDTO) (string, error) {
	canon, err := canonicalThemeSet(set)
	if err != nil {
		return err.Error(), nil
	}
	refusal, err := dayPartThemeRefusalOn(q, canon.DayParts, "day_parts")
	if refusal != "" {
		refusal = fmt.Sprintf("theme set %q: %s", set.Id, refusal)
	}
	return refusal, err
}

func builtinThemeSetID(id string) bool {
	for _, set := range builtinThemeSets {
		if set.Id == id {
			return true
		}
	}
	return false
}

type themeSetQuerier interface {
	sqlRowQuerier
	sqlQuerier
}

// listedThemeSetsOn is what GET /api/theme-sets serves and what
// display_theme_set may name: the built-in sets whose themes all exist, then
// every custom set in first-saved order.
func listedThemeSetsOn(q themeSetQuerier) ([]ThemeSetListItemDTO, error) {
	out := []ThemeSetListItemDTO{}
	for _, set := range builtinThemeSets {
		refusal, err := themeSetRefusalOn(q, set)
		if err != nil {
			return nil, err
		}
		if refusal == "" {
			out = append(out, themeSetListItem(set, true))
		}
	}
	custom, err := listCustomThemeSetsOn(q)
	if err != nil {
		return nil, err
	}
	for _, set := range custom {
		out = append(out, themeSetListItem(set, false))
	}
	return out, nil
}

// listedThemeSetOn answers nil for an id that is not listed.
func listedThemeSetOn(q themeSetQuerier, id string) (*ThemeSetDTO, error) {
	sets, err := listedThemeSetsOn(q)
	if err != nil {
		return nil, err
	}
	for _, item := range sets {
		if item.Id == id {
			return &ThemeSetDTO{Id: item.Id, Name: item.Name, DayParts: item.DayParts}, nil
		}
	}
	return nil, nil
}

func themeSetListItem(set ThemeSetDTO, builtin bool) ThemeSetListItemDTO {
	return ThemeSetListItemDTO{
		Builtin:  builtin,
		Id:       set.Id,
		Name:     set.Name,
		DayParts: append([]ThemeScheduleEntryDTO{}, set.DayParts...),
	}
}

func themeSetUnknownRefusal(id string) string {
	return fmt.Sprintf(`display_theme_set must be "" or a theme set id list_theme_sets lists: %q`, id)
}

const themeSetWithScheduleRefusal = "display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"

const maxCustomThemeSets = maxCustomThemes

func (s *apiServer) HandleListThemeSetsApiThemeSetsGet(w http.ResponseWriter, r *http.Request) {
	sets, err := listedThemeSetsOn(s.dal.rdb)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sets)
}

func (s *apiServer) HandlePutThemeSetApiThemeSetsSetIdPut(w http.ResponseWriter, r *http.Request, setID string) {
	var body ThemeSetDTO
	if !decodeJSONBodyStrict(w, r, &body, "id", "name", "day_parts") {
		return
	}
	if body.Id != setID {
		writeError(w, http.StatusUnprocessableEntity,
			fmt.Sprintf("the body's id %q must equal the path id %q", body.Id, setID))
		return
	}
	if builtinThemeSetID(setID) {
		writeError(w, http.StatusUnprocessableEntity,
			fmt.Sprintf("%q is a built-in theme set id; a custom set needs its own id", setID))
		return
	}
	set, err := canonicalThemeSet(body)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}

	unlockMu := s.settingsWriteMu.Acquire()
	defer unlockMu()
	followed := s.displayThemeSet == setID
	var created bool
	err = s.dal.inTx(func(tx *writeTx) error {
		refusal, err := themeSetRefusalOn(tx, set)
		if err != nil {
			return err
		}
		if refusal != "" {
			return refuseInTx(http.StatusUnprocessableEntity, refusal)
		}
		exists, err := customThemeSetExistsOn(tx, setID)
		if err != nil {
			return err
		}
		if created = !exists; created {
			n, err := countCustomThemeSetsOn(tx)
			if err != nil {
				return err
			}
			if n >= maxCustomThemeSets {
				return refuseInTx(http.StatusUnprocessableEntity,
					"at most "+strconv.Itoa(maxCustomThemeSets)+" custom theme sets may be saved — delete one first")
			}
		}
		if err := putCustomThemeSetOn(tx, set); err != nil {
			return err
		}
		if followed {
			return putSettingOn(tx, settingDisplayThemeSchedule, encodeThemeSchedule(set.DayParts))
		}
		return nil
	})
	if err != nil {
		unlockMu()
		writeTxError(w, err)
		return
	}
	scheduleChanged := followed && !sameThemeSchedule(s.displayThemeSchedule, set.DayParts)
	if followed {
		s.applySettings(func() { s.displayThemeSchedule = append([]ThemeScheduleEntryDTO{}, set.DayParts...) })
	}
	view := s.settingsView()
	unlockMu()
	if scheduleChanged {
		s.publishSettings(requestTrigger(r))
	}
	writeJSON(w, http.StatusOK, ThemeSetWriteReceiptDTO{
		Created:              created,
		DisplayThemeSchedule: view.DisplayThemeSchedule,
		DisplayThemeSet:      view.DisplayThemeSet,
		Set:                  themeSetListItem(set, false),
	})
}

func (s *apiServer) HandleDeleteThemeSetApiThemeSetsSetIdDelete(w http.ResponseWriter, r *http.Request, setID string) {
	if builtinThemeSetID(setID) {
		writeError(w, http.StatusUnprocessableEntity,
			fmt.Sprintf("%q is a built-in theme set and cannot be deleted", setID))
		return
	}
	unlockMu := s.settingsWriteMu.Acquire()
	defer unlockMu()
	reset := s.displayThemeSet == setID
	err := s.dal.inTx(func(tx *writeTx) error {
		deleted, err := deleteCustomThemeSetOn(tx, setID)
		if err != nil {
			return err
		}
		if !deleted {
			return refuseInTx(http.StatusNotFound, "theme set '"+setID+"' not found")
		}
		if reset {
			return putSettingOn(tx, settingDisplayThemeSet, "")
		}
		return nil
	})
	if err != nil {
		unlockMu()
		writeTxError(w, err)
		return
	}
	if reset {
		s.applySettings(func() { s.displayThemeSet = "" })
	}
	themeSet := s.settingsView().DisplayThemeSet
	unlockMu()
	if reset {
		s.publishSettings(requestTrigger(r))
	}
	writeJSON(w, http.StatusOK, ThemeSetDeleteResultDTO{Deleted: true, DisplayThemeSet: themeSet, Id: setID})
}
