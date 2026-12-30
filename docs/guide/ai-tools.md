# Talk to members from an AI tool (Connect via MCP)

This page explains how to connect an AI tool to OffiCraft, what you can do through it, and where your words travel.

MCP is the standard way for AI tools to use other services. Any AI tool that supports MCP and can sign in with OAuth can connect, for example Claude or Codex.

Once a tool is connected, you talk to a member through it: "Put me through to Mira", then say what you want. The tool passes your words on, waits for the reply, and tells you what the member said. You can also ask "Which reply cards are waiting for me?" and go through the cards of all members in one conversation. If the tool can use MCP in its voice mode, you can do all of this by voice.

## Connecting

First make sure the console has a public HTTPS address. Many AI tools connect from their own servers, so they cannot reach `localhost`, a private network, or an address that only your own devices can open:

- **Tailscale Serve** does not work: only devices in your own Tailscale network can reach the address.
- **Tailscale Funnel** works: it makes the address public. A Serve address and a Funnel address look the same, so check which one is turned on.
- **cloudflared** works: it gives you a public address too.

The Claude app connects only on the standard HTTPS port, 443. Funnel can also use ports 8443 and 10000, but the Claude app cannot reach an address on those.

To set up or change the address, tell Mira "I want an AI tool to reach the console from the internet". Turn on two-factor authentication first: anyone who knows a public address can open the sign-in page. See [Protect your studio](security.md).

1. Open the console through that address, go to "Settings › Connect to OffiCraft via MCP", and press "Copy URL".
2. Add the URL to your AI tool as an MCP server; some tools call it a connector. If it asks how to sign in, choose OAuth.
3. An OffiCraft page opens. Sign in if it asks you to, check what it lists, and press "Allow".

The URL holds no key, so there is nothing secret to copy. The connection then appears under "Connected tools". Start a new conversation in the tool after connecting.

Step 2 looks different in each tool. Two examples:

- **Claude app**: add a custom connector, paste the URL, and press "Connect". On a Team or Enterprise plan, an administrator of the organization has to add the connector.
- **Codex**: run `codex mcp add officraft --url https://your-address/mcp` in a terminal. If the OffiCraft page does not open, run `codex mcp login officraft`.

## Naming a connection

A connection starts with the name the tool gives itself, so two connections from the same tool have the same name. Press the pencil beside the name on the tool's card to give each its own name, such as "My phone". The card also shows when it was connected, which helps you tell them apart.

What the tool sends from then on carries the new name; earlier messages and answers keep the old one. In messages and answers a name is cut after 40 characters, and symbols such as brackets and emoji are left out.

Signing in again from a tool that is already connected makes another connection, under the name the tool gives itself. You can disconnect the old one.

## What a connected tool may do

After you press "Allow", the tool may read and write, and may talk to every member. You can change this at any time on the tool's card, and it takes effect at once:

- **Read**: your conversations with the members it may talk to, the files those members sent you in them, their reply cards (the ones that wait for you, the ones you set aside, and the ones answered or expired in the last 24 hours, with your answers), and their unfinished tasks (title, status, current step). What members write to each other cannot be read.
- **Write**: send messages to those members, answer their reply cards, change an answer you gave, set a card aside for later, and mark one expired.
- **May talk to**: all members, or the staff members you tick. "All members" includes outsource members and anyone who joins later. Outsource members come and go, so they are one choice, "All outsource members".

The card lists what reading and writing cover. When a later version adds something to either list, a tool that has that permission on may use it too.

It cannot do anything else: it cannot change settings or tasks itself, and it cannot read secrets. Reply cards that ask for a secret can only be answered in OffiCraft.

## Going through reply cards

You do not have to connect to a member first, and you never need a card's number. Say for example:

- **"Which reply cards are waiting for me?"** The tool says how many there are and what each one asks, then goes through them with you. "Show me the ones for later" and "What did I just answer?" read the other two lists of the Ask page. You can also ask for the cards of one member only.
- **"Ask them why they recommend the first one."** The question goes to the member who opened the card. If someone else works on the task the card belongs to, the tool can ask them instead when you say so. The member sees which card you mean, and the card keeps waiting for your answer.
- **"Then take the first one."** The tool answers the card for you, also when you had set it aside.
- **"I have done that one."** Answers a card that asks you to do something yourself, and the member goes on from there.
- **"Show me this one again tomorrow morning."** The card is set aside and comes back at that time, at most 90 days ahead, as with "Later" on the Ask page. The member is not told. "Bring it back now" undoes it.
- **"Mark this one expired."** Ends a question that no longer needs an answer, and tells the member. This cannot be undone, so the tool asks you to confirm first.
- **"Change the last one to the second option."** The new answer replaces the earlier one completely, and the member who opened the card is told. What was already done because of the earlier answer is not undone. An answer cannot be taken back; if you have no new one yet, answer in words, such as "Stop for now, I will decide again".

The tool gets at most 20 cards at a time, together with how many are left, so ask it to go on. Only cards from the members the tool may talk to are listed; it is not told that there are others.

In OffiCraft only, on the Ask page:

- **Cards from members who have left.** An outsource member leaves when its task is closed, so a card it opened can disappear from the tool soon after you answer it.
- **Cards answered or expired more than 24 hours ago.** Open them by their number.

## What to expect

- **Members treat what arrives this way as said by you**, and act on it. It appears on your side of the chat, and its first line is a small robot with the name of the connection. An answer to a reply card given this way starts with the same line.
- **Nothing asks you to confirm before sending**, except when you mark a card expired. The tool is told to send at once and then say what it sent and to whom, and to ask only when your words were unclear. The tool itself may ask whether it may use the connection; that question comes from the tool, not from OffiCraft.
- **A reply can take a while.** The tool waits up to 90 seconds at a time. If the member needs longer, ask it later whether they replied.
- **Files a member sent you in chat**: ask the tool to show one, and it gives you a link that opens without signing in. A small image is also passed to the tool itself, so it can show it in the conversation and tell you what is in it. To play a video, open its link; a tool may not manage to show a video in the conversation. The link works for one hour, for anyone who has it, and stops at once when you turn off Read, stop letting the tool talk to that member, or disconnect the tool. Files on reply cards and tasks open only in OffiCraft.

## Where your words travel

- What you say to the tool, and everything it reads from OffiCraft, passes through the servers of the company that runs the tool.
- These requests do not go through the encrypted channel, even while encryption is enforced, so the relay in front of your console (for example a tunnel) can read them too. See "Encrypted channel" in [Protect your studio](security.md).
- Anyone who can use your account in that tool can talk to your members as you. Protect that account as well as this one.

## Disconnecting

Press "Disconnect" on the tool's card. It stops working at once, including a reply it is waiting for. Removing OffiCraft in the tool alone leaves the connection in OffiCraft, so disconnect it here too. To use it again, connect it in the tool and allow it once more; that makes a new connection with the settings of a new one, under the name the tool gives itself.

## Related pages

- [Protect your studio](security.md)
- [Use it on your phone](mobile.md)
- [Assigning work and answering reply cards](daily.md)
- [Send outside events to members automatically (webhooks)](webhook.md)
