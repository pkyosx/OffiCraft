package main

// dal_custom_theme_sets.go — the owner's theme sets (migration 00135). The row
// holds the canonical ThemeSetDTO; admission is themeSetRefusalOn, never here.

import (
	"encoding/json"
	"fmt"
	"log"
	"strconv"
)

func listCustomThemeSetsOn(q sqlQuerier) ([]ThemeSetDTO, error) {
	rows, err := q.Query(`SELECT set_id, theme_set FROM custom_theme_set ORDER BY order_idx`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ThemeSetDTO{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		set, err := decodeStoredThemeSet(id, raw)
		if err != nil {
			// Only a hand-edited row gets here; one bad row must not take the
			// list, theme deletes and start-up down with it.
			log.Printf("[theme-sets] skipping a stored set: %v", err)
			continue
		}
		out = append(out, set)
	}
	return out, rows.Err()
}

func customThemeSetExistsOn(q sqlRowQuerier, id string) (bool, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM custom_theme_set WHERE set_id = ?`, id).Scan(&n)
	return n > 0, err
}

func decodeStoredThemeSet(id, raw string) (ThemeSetDTO, error) {
	var set ThemeSetDTO
	if err := json.Unmarshal([]byte(raw), &set); err != nil {
		return ThemeSetDTO{}, fmt.Errorf("stored theme set %s is not decodable: %w", strconv.Quote(id), err)
	}
	if set.DayParts == nil {
		set.DayParts = []ThemeScheduleEntryDTO{}
	}
	return set, nil
}

// putCustomThemeSetOn appends a new set (MAX + 1) and leaves order_idx alone
// on a replace, so an edited set keeps its place in the list.
func putCustomThemeSetOn(ex sqlExecer, set ThemeSetDTO) error {
	raw, err := json.Marshal(set)
	if err != nil {
		return err
	}
	_, err = ex.Exec(`
		INSERT INTO custom_theme_set (set_id, theme_set, order_idx, updated_at)
		VALUES (?, ?, COALESCE((SELECT MAX(order_idx) + 1 FROM custom_theme_set), 0), ?)
		ON CONFLICT (set_id) DO UPDATE SET
			theme_set = excluded.theme_set, updated_at = excluded.updated_at`,
		set.Id, string(raw), nowSecs())
	return err
}

func deleteCustomThemeSetOn(ex sqlExecer, id string) (bool, error) {
	res, err := ex.Exec(`DELETE FROM custom_theme_set WHERE set_id = ?`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

func countCustomThemeSetsOn(q sqlRowQuerier) (int, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM custom_theme_set`).Scan(&n)
	return n, err
}
