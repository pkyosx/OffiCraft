-- +goose Up
-- The owner's own theme sets, one row per set. `theme_set` is the set as
-- PUT /api/theme-sets/{set_id} stored it ({id, name, day_parts}); the CHECK keeps
-- the key and the body's own id one fact.
CREATE TABLE custom_theme_set (
    set_id     TEXT NOT NULL PRIMARY KEY,
    theme_set  TEXT NOT NULL,
    order_idx  INTEGER NOT NULL,
    updated_at REAL NOT NULL DEFAULT 0,
    CONSTRAINT custom_theme_set_is_json CHECK (json_valid(theme_set)),
    CONSTRAINT custom_theme_set_id_matches CHECK (set_id <> '' AND json_extract(theme_set, '$.id') IS set_id)
);

-- +goose Down
-- An older binary would read a followed custom set as "" anyway; clearing it
-- here keeps the stored schedule (its day parts) as the owner's own.
DELETE FROM setting
 WHERE key = 'display.theme_set'
   AND value IN (SELECT set_id FROM custom_theme_set);
DROP TABLE custom_theme_set;
