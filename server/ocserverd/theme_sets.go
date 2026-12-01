package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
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
	if len(set.DayParts) == 0 {
		return ThemeSetDTO{}, fmt.Errorf("theme set %q: day_parts must have 2 to 6 entries", set.Id)
	}
	parts, err := canonicalThemeSchedule(set.DayParts)
	if err != nil {
		return ThemeSetDTO{}, fmt.Errorf("theme set %q: %v", set.Id, err)
	}
	return ThemeSetDTO{
		Id:       set.Id,
		Name:     ThemeSetNameDTO{Zh: trimThemeName(set.Name.Zh), En: trimThemeName(set.Name.En)},
		DayParts: parts,
	}, nil
}

// themeSetRefusalOn is the whole admission rule for a set: "" when it is
// well-formed and every theme it names exists, else why not.
func themeSetRefusalOn(q sqlRowQuerier, set ThemeSetDTO) (string, error) {
	canon, err := canonicalThemeSet(set)
	if err != nil {
		return err.Error(), nil
	}
	return themeScheduleRefusalOn(q, canon.DayParts)
}

// listedThemeSetsOn is what GET /api/theme-sets serves and what
// display_theme_set may name.
func listedThemeSetsOn(q sqlRowQuerier) ([]ThemeSetDTO, error) {
	out := []ThemeSetDTO{}
	for _, set := range builtinThemeSets {
		refusal, err := themeSetRefusalOn(q, set)
		if err != nil {
			return nil, err
		}
		if refusal == "" {
			out = append(out, cloneThemeSet(set))
		}
	}
	return out, nil
}

// listedThemeSetOn answers nil for an id that is not listed.
func listedThemeSetOn(q sqlRowQuerier, id string) (*ThemeSetDTO, error) {
	sets, err := listedThemeSetsOn(q)
	if err != nil {
		return nil, err
	}
	for i := range sets {
		if sets[i].Id == id {
			return &sets[i], nil
		}
	}
	return nil, nil
}

func cloneThemeSet(set ThemeSetDTO) ThemeSetDTO {
	set.DayParts = append([]ThemeScheduleEntryDTO{}, set.DayParts...)
	return set
}

func themeSetUnknownRefusal(id string) string {
	return fmt.Sprintf(`display_theme_set must be "" or a theme set id list_theme_sets lists: %q`, id)
}

const themeSetWithScheduleRefusal = "display_theme_set and display_theme_schedule cannot be sent together: a theme set brings its own schedule"

func (s *apiServer) HandleListThemeSetsApiThemeSetsGet(w http.ResponseWriter, r *http.Request) {
	sets, err := listedThemeSetsOn(s.dal.rdb)
	if err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sets)
}
