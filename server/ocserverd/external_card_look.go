package main

// How the page behind an external card's link looks. Its reader may not read the
// station's settings or themes, so they get copies without ids and names.

import "strconv"

const (
	externalCardLookRefusal = `external_card_look must be "theme" or "pastel"`

	// What the console shows for a theme that is not set or no longer exists
	// (frontend/src/i18n/index.tsx).
	externalCardFallbackTheme = "office"

	backgroundModeDefault = string(Tile)
)

// externalCardBackground has nil data when the theme has no background.
type externalCardBackground struct {
	mediaType string
	data      []byte
}

// externalCardLookNow gives the look and, by their place in its custom_themes,
// the themes' backgrounds. Both are nil when the station shows the plain look.
func (s *apiServer) externalCardLookNow() (*ExternalCardLookDTO, []externalCardBackground, error) {
	s.settingsMu.RLock()
	setting, theme, schedule, seasonal := s.externalCardLook, s.displayTheme, s.displayThemeSchedule, s.displaySeasonalTheme
	s.settingsMu.RUnlock()
	if setting != externalCardLookTheme {
		return nil, nil, nil
	}
	look := &ExternalCardLookDTO{
		CustomThemes: []ExternalCardCustomThemeDTO{}, Schedule: []ThemeScheduleEntryDTO{}, Seasonal: seasonal,
	}
	backgrounds := []externalCardBackground{}
	shownAs := map[string]string{}
	show := func(id string) (string, error) {
		if displayThemeAllowed[id] {
			return id, nil
		}
		if shown, ok := shownAs[id]; ok {
			return shown, nil
		}
		row, err := s.dal.GetCustomTheme(id)
		if err != nil {
			return "", err
		}
		if row == nil {
			return externalCardFallbackTheme, nil
		}
		bundle, err := decodeStoredThemeBundle(*row)
		if err != nil {
			return "", err
		}
		custom, background := externalCardCustomTheme(bundle)
		shownAs[id] = "custom-" + strconv.Itoa(len(look.CustomThemes))
		look.CustomThemes = append(look.CustomThemes, custom)
		backgrounds = append(backgrounds, background)
		return shownAs[id], nil
	}
	var err error
	if look.Theme, err = show(theme); err != nil {
		return nil, nil, err
	}
	for _, slot := range schedule {
		shown, err := show(slot.Theme)
		if err != nil {
			return nil, nil, err
		}
		look.Schedule = append(look.Schedule, ThemeScheduleEntryDTO{Start: slot.Start, Theme: shown})
	}
	return look, backgrounds, nil
}

func externalCardCustomTheme(bundle ThemeBundleDTO) (ExternalCardCustomThemeDTO, externalCardBackground) {
	const zone = "canvas"
	mode := backgroundModeDefault
	if bundle.BackgroundModes != nil && (*bundle.BackgroundModes)[zone] != "" {
		mode = (*bundle.BackgroundModes)[zone]
	}
	var background externalCardBackground
	if bundle.Backgrounds != nil {
		if mediaType, data, err := decodeBackgroundValue((*bundle.Backgrounds)[zone]); err == nil {
			background = externalCardBackground{mediaType: mediaType, data: data}
		}
	}
	return ExternalCardCustomThemeDTO{
		BackgroundMode: ExternalCardCustomThemeDTOBackgroundMode(mode),
		Colors:         bundle.Colors,
		HasBackground:  background.data != nil,
	}, background
}
