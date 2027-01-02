# Use it on your phone

This page explains how your phone connects to the console, which features you can use on your phone, and push notifications.

![The Ask page on a phone](assets/cockpit-mobile-ask.png)

![The Office page on a phone](assets/cockpit-mobile-office.png)

## Letting your phone reach the console

The console **only accepts connections from the computer OffiCraft is installed on**, and this cannot be changed. To connect from your phone, tell Mira "**I want to reach the console from somewhere other than this computer**". Mira sets up a forwarding tool (cloudflared or Tailscale Funnel) and gives you the public address to use on your phone. If you want only your own devices to be able to connect, tell Mira so; cloud AI tools such as the Claude app and outside services such as Slack cannot reach a private address.

- **Turn on two-factor authentication before opening access.** Anyone who knows the address can open the sign-in page. A passkey does not replace two-factor authentication: even with a passkey, you can still sign in with only the password.
- **Your phone cannot reach the console while the computer is shut down or asleep.**

## Signing in on your phone

On your phone you sign in the same way as on the computer, with your password and two-factor authentication. You can also add a passkey and sign in with Face ID or a fingerprint instead. **Add the passkey on your phone, using the forwarded address.** A passkey added on the computer through a `localhost` address does not work on your phone.

After you sign in, the phone's browser joins the encrypted channel by itself, the encrypted connection that a tunnel in between cannot read. While encryption is enforced (the setting that makes the server accept only the encrypted channel), a phone that has not joined shows a sign-in page that looks the same, with your password and your two-factor code if you use one; signing in there also joins the phone's browser to the encrypted channel and opens the console. With a passkey added at this address, "Sign in with a passkey" does the same without the password. Each address counts as a separate browser, so a phone that opens a new forwarded address joins again there. See "Encrypted channel" in [Protect your studio](security.md).

## Home screen and push notifications

- **Add to Home Screen**: use "Share › Add to Home Screen" in Safari or "Add to Home screen" in the Chrome menu. After that, the console opens full screen like a standalone app.
- **Push notifications**: this device can notify you when a member needs your decision on a reply card, and when a member sends you a message. The notification shows the member's name and the card's title or the start of the message; tapping it opens that card or chat. To turn notifications on, fill in "Notification email" in the Profile menu, tap the bell icon at the top, and allow notifications when the phone asks. Then choose in "Notifications on this device": "Reply cards" starts on and "Messages" starts off. Tap the bell again at any time to change this; with both off, this device gets no notifications.

Keep in mind:

- **On iPhone and iPad, add the console to the Home Screen first.** You can only turn on notifications after opening the console from the Home Screen, and the system must be iOS/iPadOS 16.4 or later.
- Each device turns notifications on separately and has its own "Reply cards" and "Messages" switches.
- Notifications can appear on the lock screen, where anyone who sees the phone can read the member's name and the text. To hide them there, use the phone's own notification settings.
- Your notification email is given to the push service run by your browser's maker; it does not stay only on your server.

## The phone layout

The phone has the same features as the computer, but shows one area at a time: "Office" first shows the member list, and tapping a member opens its chat; "Ask" lets you answer reply cards directly; "Task" shows each task's status, steps, and notes.

## Related pages

- [Protect your studio](security.md)
- [Assigning work and answering reply cards](daily.md)
- [Tracking task progress](tasks.md)
- [Troubleshooting and FAQ](troubleshooting.md)
