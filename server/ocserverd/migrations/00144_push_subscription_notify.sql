-- +goose Up
-- What each browser is notified of. The defaults are also what the browsers
-- already subscribed get.
ALTER TABLE push_subscription ADD COLUMN notify_reply_cards INTEGER NOT NULL DEFAULT 1;
ALTER TABLE push_subscription ADD COLUMN notify_messages INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE push_subscription DROP COLUMN notify_messages;
ALTER TABLE push_subscription DROP COLUMN notify_reply_cards;
