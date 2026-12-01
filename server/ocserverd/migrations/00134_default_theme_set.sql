-- +goose Up
-- A station whose schedule is exactly the office set (06:00 day, 16:00 dusk,
-- 18:30 night, which 00120 writes on a fresh install) now follows that set by
-- id; every other station keeps its schedule as its own. Compared as JSON so
-- spacing does not matter; an unparseable value compares as NULL.
INSERT INTO setting (key, value, updated_at)
SELECT 'display.theme_set', 'office', 0
WHERE EXISTS (
  SELECT 1 FROM setting
  WHERE key = 'display.theme_schedule'
    AND CASE WHEN json_valid(value) THEN json(value) END =
        json('[{"start":"06:00","theme":"modern-office-desk-day"},{"start":"16:00","theme":"modern-office-desk-dusk"},{"start":"18:30","theme":"modern-office-desk-night"}]')
)
ON CONFLICT (key) DO NOTHING;

-- +goose Down
-- The older binary does not read the key. The schedule row already holds the
-- day parts last written with the set, so nothing else moves.
DELETE FROM setting WHERE key = 'display.theme_set';
