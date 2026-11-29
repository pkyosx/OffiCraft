-- +goose Up
-- The studio name setting is gone: the tab title, the login page and the TOTP
-- issuer are fixed to "OffiCraft". get_settings enumerates the key space
-- code-side, so a row left here would be invisible and undeletable.
DELETE FROM setting WHERE key = 'org.name';

-- +goose Down
-- NOT REVERSIBLE. The Up kept no copy of the name; an older binary reads the
-- absent row as "never set" and falls back to its localized default.
SELECT 1;
