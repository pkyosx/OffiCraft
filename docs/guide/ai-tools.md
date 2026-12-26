# Talk to members from the Claude app (Connect via MCP)

This page explains how to connect an AI tool such as the Claude app to OffiCraft, what you can do through it, and where your words travel.

Once it is connected, you can talk to a member from Claude by voice or by typing: "Put me through to Mira", then say what you want. Claude passes your words on, waits for the reply, and tells you what the member said. MCP is the standard way for AI tools to use other services.

## Connecting

First make sure the console has a public HTTPS address: Claude connects from its own servers, so it cannot reach `localhost` or a private network. If you have no such address yet, see [Use it on your phone](mobile.md).

1. Open the console through that address, go to "Settings › Connect to OffiCraft via MCP", and press "Copy URL".
2. In Claude, add a custom connector and paste the URL. If Claude asks how to sign in, choose OAuth. On a Team or Enterprise plan, an administrator of the organization has to add the connector.
3. Press "Connect" in Claude. An OffiCraft page opens; sign in if it asks you to, check what it lists, and press "Allow".

The URL holds no key, so there is nothing secret to copy. The connection then appears under "Connected tools". Start a new conversation in Claude after connecting.

## What a connected tool may do

After you press "Allow", the tool may read and write, and may talk to every member. You can change this at any time on the tool's card, and it takes effect at once:

- **Read**: your conversations with the members it may talk to, the files those members sent you in them, the reply cards from them that wait for you, and their unfinished tasks (title, status, current step). What members write to each other cannot be read.
- **Write**: send messages to those members, and answer their reply cards.
- **May talk to**: all members, or the staff members you tick. "All members" includes outsource members and anyone who joins later. Outsource members come and go, so they are one choice, "All outsource members".

The card lists what reading and writing cover. When a later version adds something to either list, a tool that has that permission on may use it too.

It cannot do anything else: it cannot change settings or tasks itself, and it cannot read secrets. Reply cards that ask for a secret, or ask you to do something yourself, can only be answered in OffiCraft.

## What to expect

- **Members treat what arrives this way as said by you**, and act on it. It appears on your side of the chat with a small robot; tap the robot to see which tool sent it. A reply card answered this way has the same robot in front of your answer.
- **Nothing asks you to confirm before sending.** Claude is told to send at once and then say what it sent and to whom, and to ask only when your words were unclear. Claude itself may ask whether it may use the connector; that question comes from Claude, not from OffiCraft.
- **An answer to a reply card cannot be changed from Claude.** Change it in OffiCraft.
- **A reply can take a while.** Claude waits up to 90 seconds at a time. If the member needs longer, ask Claude later whether they replied.
- **Files a member sent you in chat**: ask Claude to show one, and it gives you a link that opens without signing in. A small image is also passed to Claude itself, so it can show it in the conversation and tell you what is in it. To play a video, open its link; Claude does not always manage to show a video in the conversation. The link works for one hour, for anyone who has it, and stops at once when you turn off Read, stop letting the tool talk to that member, or disconnect the tool. Files on reply cards and tasks open only in OffiCraft.

## Where your words travel

- What you say to Claude, and everything Claude reads from OffiCraft, passes through the servers of the company that runs the tool.
- These requests do not go through the encrypted channel, even while encryption is enforced, so the relay in front of your console (for example a tunnel) can read them too. See "Encrypted channel" in [Protect your studio](security.md).
- Anyone who can use your account in that tool can talk to your members as you. Protect that account as well as this one.

## Disconnecting

Press "Disconnect" on the tool's card. It stops working at once, including a reply it is waiting for. Removing the connector in Claude alone leaves the connection in OffiCraft, so disconnect it here too. To use it again, press "Connect" in Claude and allow it once more; that makes a new connection with the settings of a new one.

## Related pages

- [Protect your studio](security.md)
- [Use it on your phone](mobile.md)
- [Assigning work and answering reply cards](daily.md)
- [Send outside events to members automatically (webhooks)](webhook.md)
