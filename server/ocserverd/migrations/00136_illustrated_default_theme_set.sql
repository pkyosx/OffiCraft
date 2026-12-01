-- +goose Up
-- A new studio starts on the OffiCraft Illustrated set. 00120/00134 have just
-- written the office default on a fresh install, so this switches only a
-- station nobody has claimed yet (migrate runs before the claim) whose
-- appearance is still exactly that office default; every other station keeps
-- what it has. The test is taken once, before the three rows it reads change.
CREATE TEMP TABLE illustrated_default_00136 AS
SELECT 1 AS switch
WHERE COALESCE((SELECT value FROM setting WHERE key = 'auth.password_hash'), '') = ''
  AND COALESCE((SELECT value FROM setting WHERE key = 'display.theme_set'), '') = 'office'
  AND COALESCE((SELECT value FROM setting WHERE key = 'display.theme'), '') = 'modern-office-desk-day'
  AND (SELECT CASE WHEN json_valid(value) THEN json(value) END
         FROM setting WHERE key = 'display.theme_schedule') =
      json('[{"start":"06:00","theme":"modern-office-desk-day"},{"start":"16:00","theme":"modern-office-desk-dusk"},{"start":"18:30","theme":"modern-office-desk-night"}]');

-- ⚠️ The day parts are the twin of "officraft-illustrated" in theme_sets.json.
INSERT INTO setting (key, value, updated_at)
SELECT 'display.theme_schedule',
       '[{"start":"06:00","theme":"officraft-illustrated-morning"},{"start":"11:30","theme":"officraft-illustrated-noon"},{"start":"16:00","theme":"officraft-illustrated-dusk"},{"start":"18:30","theme":"officraft-illustrated-night"}]',
       0
FROM illustrated_default_00136 WHERE true
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

INSERT INTO setting (key, value, updated_at)
SELECT 'display.theme', 'officraft-illustrated-morning', 0
FROM illustrated_default_00136 WHERE true
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

INSERT INTO setting (key, value, updated_at)
SELECT 'display.theme_set', 'officraft-illustrated', 0
FROM illustrated_default_00136 WHERE true
ON CONFLICT (key) DO UPDATE SET value = excluded.value;

DROP TABLE illustrated_default_00136;

-- +goose Down
-- Nothing to undo: the release before this one already ships the illustrated
-- set and its themes.
SELECT 1;
