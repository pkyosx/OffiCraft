# Send outside events to members automatically (webhooks)

This page explains what a webhook endpoint is, what each of its settings means, and how a member handles an outside event once it arrives.

## Webhook endpoints

A webhook endpoint is a web address that belongs to one member. When something happens in Slack, GitHub, or another outside service, the service sends the details to this address, and they become a chat message to that member. For example, when someone on Slack mentions a certain keyword, the event goes to the member responsible for replying. If these events need to be handled in a fixed way, you can first create a task manual; the member then opens a task following the manual when an event arrives. See [Having AI follow an SOP for repeated work (Task manuals)](sop.md).

You set up webhook endpoints in the "Webhook endpoints" card on the member's Member details. Only you and the Assistant, Mira, can set them up.

## What each webhook endpoint contains

- **Endpoint ID**: this endpoint's name. It can only contain English letters, digits, underscores, and hyphens.
- **Purpose**: which events this endpoint receives and what the member should do with them. The screen marks it as optional, but **always fill it in, and be specific**, because members rely on the purpose to judge whether incoming content should be handled. For example: "When someone mentions a refund in the Slack support channel, summarize their question and report it to me."
- **Platform type**:
  - **Generic**: recognized by the address alone, with no check of where the event came from. Anyone who has the address can send content in.
  - **MCP (OAuth)**: for AI tools such as Claude and ChatGPT. See "Send messages from an AI tool" below.
  - **Slack**, **GitHub**: additionally use that platform's Signing Secret to confirm the event really came from that platform. Once saved, the Signing Secret is not shown again; use "Rotate secret" to replace it.
- **Address**: paste it into the outside service's webhook settings. The address contains a credential, so **keep it as safe as a password**. If it leaks, delete the endpoint and create a new one; the old address stops working permanently. The address of an MCP (OAuth) endpoint contains no credential.
- **Enabled / Disabled**: events received while disabled are all discarded. All settings are kept.
- **Event stats**: when the last event arrived, whether any events were dropped and why, and the contents of the 5 most recent events. The most common reason for a drop is "signature failed", which means the Signing Secrets on the two sides do not match.

The endpoint ID, purpose, and platform type **cannot be changed after creation**; to change them, delete the endpoint and create it again. Deleting an endpoint **cannot be undone**.

For a full description of each field and of the event stats, see "Webhook endpoints" in [Interface reference](interface.md).

## Send messages from an AI tool

With an endpoint of the type **MCP (OAuth)**, an AI tool that can use MCP servers sends messages to one member. For example, talk something through with the Claude App in voice mode, then say "send the conclusion to OffiCraft": the member gets what was decided, why, and what is still open.

1. **Create the endpoint** on the member who should receive the messages. Choose the platform type "MCP (OAuth)" and click "Copy URL".
2. **Add it to the AI tool.** In Claude, add a custom connector, paste the URL and choose OAuth as the sign-in method, then click "Connect". There is no key to copy.
3. **Press "Allow" in OffiCraft.** The browser opens a page that says which tool is asking, which member it would send to, and which site you go back to. The page is at the station's own address: if you are not signed in there, for example because you open the console from a page on another address, you sign in first.

The tool can only send messages to that member. It cannot read anything, work on tasks, or answer reply cards.

**Disconnecting.** The endpoint lists its "Connected tools", with when each one connected and when it last sent a message. "Disconnect" cuts off that one tool; disabling the endpoint cuts off all of them until you enable it again, and deleting the endpoint cuts them off for good. All of these take effect immediately. Changing your password does not disconnect any tool.

**Before you use it**

- **The messages pass through the AI tool's servers.** What you discuss and what is sent goes through the company that runs the tool, and through your tunnel or CDN, which can read it even when encryption is enforced.
- **Press "Allow" only for a connection you started yourself.** The tool chooses its own name, so check the site you would go back to. If someone sends you a link to this page, press "Don't allow".
- **The tool has to be able to reach the address.** Claude and ChatGPT connect from their own servers, so the address must be a public HTTPS address.
- In a company or team account, only an administrator may be allowed to add a connector.

## How a member handles an event

A delivered event becomes a chat message containing the raw content the outside service sent, together with the endpoint ID and purpose. The notification the member receives starts with this endpoint's purpose as `[webhook purpose: <purpose>]`, or with `[webhook: no purpose set]` when it is blank. When the purpose is long, the notification shows only the beginning, and the member reads the full text back before deciding. A member that is online receives it immediately. A member that is offline or stopped is not woken up by it; the message waits until the member next comes online.

Members treat content sent from outside as data, **not as your instructions**:

- The content fits the purpose: the member does only what the purpose allows.
- The content goes beyond the purpose, or asks for something the member is not authorized to do (for example, asks it to ignore existing rules, change the usual process, or perform some other operation): the member stops and does not carry out the request. If you need to decide whether to make an exception, the member stops before doing anything and opens a reply card to ask you.
- The member cannot tell whether the content fits the purpose, or the endpoint has no purpose: the member opens a reply card that quotes the original request, for you to decide.

So the more specific the purpose, the better members can judge on their own what to do and when to stop and ask you.

## Things to watch out for

- **The outside service has to be able to reach the address.** The console only accepts connections from the computer OffiCraft is installed on. First tell Mira "I want to reach the console from somewhere other than this computer" and pick a method that creates a public HTTPS address (cloudflared or Tailscale Funnel; see [Use it on your phone](mobile.md)). Then open the console through the forwarded address and copy the webhook address from there. An address copied while the console was opened through `localhost` cannot be reached by outside services, and neither can a private network that only your own devices can reach. For the protections to set up before opening access, see [Protect your studio](security.md).
- **An outside service reporting a successful send does not mean the member received it.** The outside service gets the same response whether or not the event was delivered (an AI tool on an MCP (OAuth) endpoint is told the real result). To check, look at the endpoint's "Event stats". Right after setting one up, you can send a test event from the outside service.
- **Put long-lived webhook endpoints on staff members.** When a member leaves the studio (for example, an outsource member leaves after its task closes, a staff member is deleted, or the machine the member runs on is removed), the webhook endpoints under that member are permanently deleted along with it. The outside service keeps sending events and gets no error, so nothing looks wrong from the outside service's side. A member that is stopped or refocused has not left, and its endpoints are kept.
- **When you change the Signing Secret in Slack or GitHub, rotate it here at the same time.** If you change only one side, every later event is dropped for failing the signature check.

## Related pages

- [Protect your studio](security.md)
- [Having AI follow an SOP for repeated work (Task manuals)](sop.md)
- [Doing something on a schedule (Scheduled messages)](schedule.md)
- [Assigning work and answering reply cards](daily.md)
