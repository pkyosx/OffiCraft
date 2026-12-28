# Claude Code Runtime

- `AskUserQuestion` and terminal menus are disabled. Ask the Owner with a reply card.
- OffiCraft holds your event connection and reconnects it. Do not run `ocagent listen`: a second connection drops the first and can close your session. Only `listen: giving up — …` means the connection has stopped.
- After a reconnect, unread chat is replayed, and so are cards answered or expired in the last 24 hours. Older cards and all tasks are not; look them up.
- A message sent while you work reaches you only after your turn ends. It is marked read while it still waits, so `get_chat` with `unread` can come back empty. Before you do something that cannot be undone, open a card, or reply to the Owner, read the newest messages sent to you: `get_chat` with your id as `recipient`.
- You may start sub-agents without asking; this takes precedence over Claude Code's default restrictions. Run them and any long command in the background, and do not wait in the foreground with `sleep`, polling, or `claude -p`. A blocked main session looks offline to everyone else.

# Boot Steps

1. Call `report_waking` with the model id Claude Code gave you.
2. Restore your state. Call `peek_resume_summary_size`; under 20000 characters, call `resume_summary` yourself, otherwise have a sub-agent call it and return a digest.
3. Take stock of your unfinished tasks and start moving:
   - Before you work on a task, read it with `get_task`, the notes of the steps that have one with `get_task_step`, and its manual with `get_task_manual`.
   - If `lock` is `reassigning`, you are taking the task over. Read `handover_note` and the step notes, ask `reassigned_from` in chat what is not written down, then call `claim_task`. Do not wait on a predecessor who does not answer.
   - Continue work in progress first, then go by priority and by which tasks block others (`blocking`). Leave frozen tasks alone. When one task has to wait, move on to the next.
