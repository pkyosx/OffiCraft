-- +goose Up
-- Outsource members still on the roster take the name a member hired today gets
-- (OutsourceCodename): the task number, and "-n" for the task's nth worker with
-- released ones counted. Released members keep the name they left with. A name
-- that is already taken is left alone: the unique index would otherwise stop the
-- station from starting.
UPDATE member
SET codename = named.want, name = named.want
FROM (
  SELECT id, linked_task_id ||
    CASE WHEN nth = 1 THEN '' ELSE '-' || nth END AS want
  FROM (
    SELECT id, linked_task_id,
      ROW_NUMBER() OVER (PARTITION BY linked_task_id ORDER BY created_ts, id) AS nth
    FROM member
    WHERE kind = 'outsource' AND linked_task_id <> ''
  )
) AS named
WHERE member.id = named.id
  AND member.roster_status <> 'removed'
  AND member.codename IS NOT NULL
  AND member.codename <> member.linked_task_id
  AND substr(member.codename, 1, length(member.linked_task_id) + 1) <> member.linked_task_id || '-'
  AND NOT EXISTS (SELECT 1 FROM member AS other WHERE other.codename = named.want);

-- +goose Down
-- The older binary shows whatever name the row holds; the former names are only
-- in the backup taken before the upgrade.
SELECT 1;
