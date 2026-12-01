-- +goose Up
-- Stored custom themes drop their `avatars.owner` image: there is no CEO
-- avatar. The read path skips the key as well, so a row this misses still never
-- serves it. json_type raises on malformed JSON, but custom_theme's CHECK
-- (json_valid(bundle)) means no such row can exist here.
UPDATE custom_theme
   SET bundle = json_remove(bundle, '$.avatars.owner')
 WHERE json_type(bundle, '$.avatars.owner') IS NOT NULL;

-- +goose Down
-- NOT REVERSIBLE. The Up kept no copy of the images; an older binary reads the
-- theme as one without a CEO avatar and shows the built-in glyph.
SELECT 1;
