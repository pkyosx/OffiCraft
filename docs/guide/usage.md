# Manage AI accounts and usage

After reading this page, you can use the Monitor tab to see how much each account has used and roughly what it has cost, and which account and model each member is on. You can also sign machines in to an account and install or upgrade Claude Code and Codex from there.

## Whose account the usage counts against

Members use your own Claude and Codex accounts, so all usage and cost count against your accounts. Conversations are sent to Anthropic or OpenAI as usual.

## Viewing usage in the Monitor tab

Open the Monitor tab to see:

- **Accounts**: how much each account has used in its "5-hour window" and "7-day window". When an account is being used up too fast, it is marked "overheated"; when it runs out, it is marked "Limit reached" along with the reset time.
- **est.**: each account's accumulated estimated cost.
- **AI Sessions**: which machine each member is on, which account and model it uses, and roughly how much it has cost.

For a full description of every field, see "Monitor" in [Interface reference](interface.md).

## Signing in to an account and installing or upgrading Claude Code or Codex

"Machines" in the Monitor tab lists every machine. Click the version number in the Claude or Codex column to open a menu:

- **Sign in**: sign this machine in to a Claude or Codex account. Members on this machine then use that account. If the machine is already signed in, it switches to the newly signed-in account once you finish.
- **Upgrade Claude Code** (Claude column) or **Upgrade Codex** (Codex column): upgrade the Claude Code or Codex that members on this machine use. Members already running keep their version until they are started again.

If a machine does not have Claude Code or Codex, its column shows "not installed". Click that text and choose **Install Claude Code** or **Install Codex**: the machine runs the official installer and installs the latest version. When it finishes, choose "Sign in to Claude Code" or "Sign in to Codex" in the same window; members can use Claude Code or Codex on that machine only after it is signed in.

## When an account runs out

When an account's usage runs out, an exclamation mark appears next to the name of every member using that account, with the reason "usage limit reached". The members recover once the reset time arrives, and then handle what reached them while they were stopped. For the other reasons behind the exclamation mark and what to do about them, see "Reading a member's status" in [Adding members and hiring outsource](members.md).

## Related pages

- [Assigning work and answering reply cards](daily.md)
- [Adding members and hiring outsource](members.md)
- [Making members remember what you taught them (Lore)](lore.md)
- [Interface reference](interface.md)
