-- +goose Up
-- Codex members are handed over on ctx.notice_pct / ctx.handover_pct like every
-- other member. Nothing reads these two rows any more, so a row left here would
-- be invisible and undeletable.
DELETE FROM setting WHERE key IN ('codex.compaction_threshold', 'codex.notice_round');

-- +goose Down
-- NOT REVERSIBLE. The Up kept no copy of the rounds; an older binary reads the
-- absent rows as "never set" and falls back to its defaults (final round 3,
-- notice round 2).
SELECT 1;
