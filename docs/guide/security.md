# Protect your studio

After reading this page, you can control who gets into the console, prepare before opening access from your phone or from outside, know what the encrypted channel protects and what it does not, and know which keys and files you need to keep safe.

Behind the console is your entire studio: members have wide permissions on your computer, and the Secret tab holds the account keys you have handed to members. So set up how you sign in to the console first, and only then think about connecting from outside.

---

## Before opening access from outside

By default, the console can only be opened on the computer OffiCraft is installed on; phones and other computers cannot connect directly. To use it from a phone or another computer, tell Mira "I want to reach the console from somewhere other than this computer". See [Use it on your phone](mobile.md).

**Before forwarding is turned on, do these first:**

1. Make sure your sign-in password is hard to guess. Once outside access is open, other people can reach the sign-in page too.
2. Turn on two-factor authentication. A passkey does not replace two-factor authentication: even with a passkey, you can still sign in with only the password.
3. Shorten your login lifetime if needed.

**Do not open access from outside without HTTPS.** Tunnel tools such as cloudflared give you a public HTTPS address, and anyone who knows the address can open the sign-in page. The forwarding feature of private networks such as Tailscale (for example `tailscale serve`) can only be reached by your own devices. Tailscale Funnel, on the other hand, makes the address public, and anyone who knows it can open the sign-in page.

If someone opens a forwarded address with `http://`, the console moves the browser to the same address on `https://` before the sign-in page appears, and tells the browser to use only `https://` for that address for the next day. Addresses on the computer OffiCraft is installed on (`http://127.0.0.1` and `http://localhost`) stay on `http://`. **A forwarding setup that only offers `http://` (for example a reverse proxy on your home network, or a private network's IP address) cannot be used to open the console**: the browser is moved to `https://` and fails to connect. The page that does the moving is itself loaded over `http://`, so it could still be altered on the way; to close that gap, the forwarding service has to send `http://` visitors to `https://` itself.

Once a public address is open, your webhook endpoint addresses (URLs other services call to send events in) are exposed along with it. A webhook address needs no sign-in; anyone who has it can send events to a member. So only enter webhook addresses in the services you are connecting. For what to do if an address leaks, see [Send outside events to members automatically (webhooks)](webhook.md).

---

## Sign-in password

The password you set the first time you opened the console is the password for signing in to the console. It is at least 8 characters long.

**Changing your password**: click the avatar in the top-right corner › Account security › Change password. After you change it, the console is signed out on every other device that was signed in, and you have to sign in again with the new password.

If you forget your password, you reset it by running a command on the computer OffiCraft is installed on. For the steps, see "Forgot your password, lost your authenticator, or a passkey stops working" in [Troubleshooting and FAQ](troubleshooting.md).

---

## Two-factor authentication

Once it is on, every password sign-in also asks for the 6-digit code shown in an authenticator app (for example Google Authenticator, 1Password, or the Passwords app built into iPhone). Turning it on is recommended if the console will be reached from outside.

To turn it on: click the avatar in the top-right corner › Account security › Two-factor authentication. If it shows "Not enabled on this server", first click **Enable two-factor for this server**; this only makes the option available. Then scan the QR code with your authenticator app as the screen shows, then enter the code.

**If you lose your authenticator**, you turn two-factor authentication off by running a command on the computer OffiCraft is installed on. For the steps, see "Forgot your password, lost your authenticator, or a passkey stops working" in [Troubleshooting and FAQ](troubleshooting.md).

For a description of the settings screen, see "Account security and sign-in" in [Interface reference](interface.md).

---

## Passkeys

A passkey lets you sign in with Face ID, Touch ID, a fingerprint, your device passcode, or a physical security key, without typing your password or a two-factor code. Signing in with your password still works.

To add one: click the avatar in the top-right corner › Account security › Passkeys, give it a device name you will recognize (for example "My laptop"), then finish in the dialog the browser shows.

After that, the sign-in page shows "Sign in with a passkey".

**Each passkey only works on the address it was added on.** If you open the console at different addresses (for example the forwarded HTTPS address and `http://localhost:7755`), add a passkey on each address separately. Passkeys cannot be used when you open the console through an IP address such as `http://127.0.0.1:7755`; open it through the `localhost` address instead. Both addresses open the same studio.

If you lose a device, delete that device's passkey from the same list.

For a description of the settings screen, see "Account security and sign-in" in [Interface reference](interface.md).

---

## Your login lifetime

How long your browser login stays active before you need to log in again is set in **Settings › Security settings › Your login lifetime**. You can choose 12 hours, 24 hours, 7 days, or 30 days; the default is 24 hours. A new setting takes effect the next time you log in.

If the console is reached from outside, or you sign in on devices other people can also use, a shorter setting is recommended.

---

## Secrets and vault.key

The values in the Secret tab, and the content of Secret reply cards that has not yet been deleted, are encrypted with a file called `vault.key` before being stored in the database. `vault.key`, the database, and the automatic backups all sit in the same folder on the same computer, and normally you do not need to deal with them. Restoring from a backup on the same computer does not require touching `vault.key` either.

You only need to be careful when you copy a database backup to another computer (for example, when you change computers): backups do not include `vault.key`, so take `vault.key` along with them. Otherwise the existing secrets cannot be read and can only be deleted and created again. Leaving `vault.key` out of backups is deliberate: someone who gets hold of only a backup cannot decrypt the secrets inside it.

Take `channel-identity.key` and `channel-opaque.key` from the same folder along too; backups do not include them either. `channel-identity.key` is the server's identity in the encrypted channel (the encrypted connection that machines and browsers use to reach the server): every machine and browser that has joined it remembers the server's public key and refuses a server with a different one. So once machines or browsers have joined, a server that starts without this file does not make a new one, and a server that finds it damaged never replaces it. It keeps the encrypted channel off for every machine and browser, including ones that have not joined yet, until the file is back in that folder and the server has been restarted (the server reads it only when it starts). `channel-opaque.key` lets a new browser join the encrypted channel with your password while enforce mode is on (the setting that makes the server accept only the encrypted channel); a server without it makes a new one when it starts, and joining with the password works again after your next password sign-in.

For the steps to back up and restore the database, see "Backup and restore" in [Troubleshooting and FAQ](troubleshooting.md). For adding, editing, and deleting secrets, and how members fetch them, see [Give members your account keys (secrets)](secrets.md).

---

## Signing keys

Signing keys are what OffiCraft uses to prove that sign-ins and share links are valid. Your sign-in, the sign-ins of members and machines, and the links copied from the share icon on files and comparisons are all checked against a signing key.

If you suspect a sign-in or a share link has leaked:

1. Turn on "Developer mode" in **Settings › Advanced settings**, go to the "Signing keys" card in **Settings › Security settings** and press "Create a new key". The new key takes over immediately, and nobody who is signed in is signed out.
2. Wait until every machine has come online at least once, so that it switches to the new key.
3. Press "Remove" next to the old key.

**Removing cannot be undone and takes effect immediately**: every sign-in and share link signed with the old key stops working, and people holding those links are not notified. Machines that have not yet switched to the new key are disconnected immediately. So before removing, make sure every machine has come online.

**After enforce mode has been turned on** (the setting that makes the server accept only its encrypted channel), these steps reach only what was signed since then. Turning enforce mode on takes every older key off the card: sign-ins signed with them stop working at once, but share links made with them keep working, and those keys can no longer be seen or removed anywhere. A share link made before enforce mode was turned on therefore cannot be stopped from the console.

For a description of the Signing keys card, see "Security settings" in [Settings](settings.md). For how long your browser login, member logins and machine logins stay active, see the same "Security settings" section.

## Encrypted channel

The encrypted channel is a second layer of encryption between the server and the machines and browsers that use it. It runs inside the connection you already have and ends inside the server itself, so a relay in between (a service that passes your traffic on, such as a Cloudflare tunnel or a CDN) carries only encrypted bytes, even when the relay removes the HTTPS layer and can read what is inside it. The two ends recognize each other by keys OffiCraft keeps itself, not by the relay's certificate: the server by `channel-identity.key` in the same folder as the database, and each machine and browser by a key of its own that never leaves it.

A machine or browser **joins** once before it uses the channel: it remembers the server's public key, and the server records the machine's or browser's public key. **Enforce mode** makes the server accept nothing but the encrypted channel. It is off until you turn it on, on a new installation and on an upgraded one alike.

### What the channel protects on machines

Once a machine has joined, everything its warden (the program on each machine that runs the members for OffiCraft) sends to the server goes through the channel: its live event connection, heartbeats, command results, credential renewal, and self-updates. Members started on that machine after it joined do not call the server directly. `ocagent` and the member's tools send their requests to the warden's local entry, an address on the machine itself (`127.0.0.1`) that only accepts requests carrying a secret the warden hands to the members it starts, and the warden passes them on through the channel. That covers chat messages, reply cards, tasks, secrets fetched with `ocagent secret`, and the member's credential.

A relay sees that the machine keeps a connection open to `/api/channel`, when data goes through it, and how much. It cannot read or change the requests, and it cannot send a request in the machine's name.

On a machine, a relay can still read:

- The requests of members started before the machine joined. They keep their direct connection until they restart, and carry a yellow exclamation mark until then.
- The request with which an upgraded machine joins: the warden sends its new public key together with its existing machine credential, before the channel exists.
- What the classic install command (the one a browser that has not joined is given) sends and downloads. The install command a joined browser gives you downloads the warden outside the channel too, but runs it only if its SHA-256 matches the one in the command, trusts only this server's key, and sends its one-time join code only inside the channel.

### What the channel protects in a browser

A browser joins by itself after you sign in. It makes a key for this purpose that cannot be copied out of the browser. From then on, the console's background worker (a part of the console that runs in the browser alongside the page) sends every request the console makes to the server through the channel: sign-ins, chat, tasks, secrets, attachments, and the live event connection. If the channel cannot open, the console shows a page saying so and sends nothing unencrypted.

This protection holds as long as the console's page code is the code the server sent. The page code itself (the HTML, the scripts, and the background worker) is still loaded the usual way, through your forwarding.

In a browser, a relay can still read:

- What a browser sends before it has joined. With enforce mode off, that is the sign-in itself, including your password, and the first requests right after it; and in a browser that is already signed in when the server is upgraded, the requests from its first load of the upgraded console until it has joined, a moment later.
- Share links opened in a browser that has not joined, by you or by anyone you gave them to.

### What the channel does not protect

- **The console's page code.** Someone who can change what your relay delivers can replace the console's page code, and the replaced code can read the password you type and everything the console shows. The encrypted channel does not stop this.
- **Share links.** They keep working while enforce mode is on, for anyone who has them, and their content passes the relay readable when they are opened in a browser that has not joined. A share link made before enforce mode was turned on can no longer be stopped by removing a signing key: turning enforce mode on keeps the signing keys of that time for share links only, out of sight in the console, and every later turn-on adds the keys of its own time.
- **Webhook endpoints.** Outside services send their events to the webhook address directly, readable to the relay.
- **The server host itself.** Anyone who can run commands on the computer the server runs on can turn enforce mode off with `ocserverd channel-enforce off`, just as they can reset your password; that includes a member running on that computer.
- **Traffic analysis and outages.** A relay still sees when and how much data goes between each machine or browser and the server, and it can slow down or cut the connection.
- **What was taken before enforce mode was on.** Until then, a browser joins on the strength of your sign-in credential alone, and an upgraded machine on the strength of its machine credential alone. Someone who copied one of those from the relay could register a key of their own, and that key stays valid after enforce mode is turned on. Before you turn enforce mode on, check the list of joined machines and browsers and remove any you do not recognize. A red exclamation mark on a machine means a second key tried to register for it.

### After an upgrade, and on a new installation

In both cases, the server creates `channel-identity.key` when it starts and finds none while no machine or browser has joined yet, and enforce mode stays off until you turn it on.

- **After an upgrade**, each machine joins by itself the first time its upgraded warden starts, without anything for you to do. A browser that is signed in joins the first time it loads the upgraded console, and a browser that signs in later joins right after signing in. Members that were already running keep their direct connection and show a yellow exclamation mark until they restart; a Refocus, a handover, or any later start moves them to the channel. Joining a new browser with your password while enforce mode is on becomes possible once you have signed in with your password after the upgrade (a passkey sign-in does not count): that sign-in prepares what the password join needs.
- **On a new installation**, the server's own machine joins as its warden is installed, the browser you set the password in joins as soon as you are signed in, and each machine you add joins as it installs, when you copy its install command from a browser that has joined. A machine installed with the classic install command (the one a browser that has not joined is given) joins too, while enforce mode is off: by itself, the first time its warden starts, the same way as after an upgrade. Joining a new browser with your password works from the moment you set the password.

### Account security › Encrypted channel

Open it from the avatar menu › Account security › Encrypted channel; the menu row already shows how many machines and browsers have joined. Only you can change anything here. It shows:

- **This browser**: whether its encrypted channel is working; how many requests went through the channel, counted since the browser last started the console's background worker (the count is kept only in that worker's memory, so it starts again from 0 whenever the browser starts the worker again: for example after the worker has been idle for a while, after the browser itself restarts, or after a new version of the worker is installed); a note that requests sent before this browser joined, including signing in and the live connection opened at that time, went directly without the channel and are not counted, because the browser cannot see them all; and "Remove this browser from the encrypted channel".
- **Browsers waiting for approval**: browsers that joined with your password while enforce mode is on, each with its confirmation code, and "Approve" and "Reject".
- Whether the server still accepts old direct connections, and the server key fingerprint (a short string computed from the server's public key, used to compare keys). On a server that cannot use its `channel-identity.key`, it says "The encrypted channel is disabled on this server (no identity key)."
- **Joined machines and browsers**, each with when it was last used and "Remove". A machine whose key you removed stays in the list as "Removed — reinstall to rejoin" until it is reinstalled.
- **Members still on the old connection**.
- **Turn on enforce mode…**

**Removing a browser**: it can no longer use the encrypted channel with its key, but it is not signed out. The next time it opens the console, it shows "The console did not load" with the message that its key was removed, and a "Join again" button: pressing it makes the browser forget the old key and reload. While enforce mode is off, a browser whose sign-in is still valid then joins again with a new key by itself, without signing in; one whose sign-in has expired joins when you sign in. While enforce mode is on, it joins with your password and waits for approval instead. Removing the browser you are using asks first; afterwards that browser reloads and, while enforce mode is off, joins again with a new key right away (or at the next sign-in, if its sign-in has expired); while enforce mode is on, it cannot open the console until it has joined with your password and been approved.

Removing a browser therefore does not keep out someone who holds that browser: while enforce mode is off, its sign-in still works, directly or after joining again. To keep out a browser that may be in someone else's hands, also create a new signing key and remove the old one, as described under "Signing keys", or turn on enforce mode.

**Removing a machine**: the server refuses every new request its warden and the members running on it send with the removed key, and the machine's old credential cannot register a new key. It comes back on the channel only when you run a new install command on that machine (Monitor › Machines › the machine's name › "Install", or "Reinstall" while it is online, from a browser that has joined); this works while enforce mode is on too. For the server's own machine, "Install" reinstalls it right away; once you have removed its key, only you can do that, and the assistant is refused. Until it is reinstalled, its warden stays offline once its live connections end, whether enforce mode is on or off: it does not fall back to the direct connection, also after a restart.

Removing a machine does not cut the live connections it already has open. A connection that is already streaming with the removed key, such as the live event connection of the warden or of a member, keeps going: the server does not close it, and there is no time limit. It ends only when that end disconnects, so the machine and its members can stay online. A warden that is working normally notices the removal only when it opens a new connection to the server and the server refuses its key during the handshake (a request on a connection that is already open is refused and makes the warden connect again, which is when it notices). From then on it opens no new connections to the server, but that does not close a live connection it already has open. Restarting the server closes every connection. After that:

- While enforce mode is on, the machine cannot connect again: its removed key is refused during the handshake, and the server refuses every connection that does not come through the channel.
- While enforce mode is off, the machine's own warden stays offline, as above. But removing the key does not touch the machine's sign-in credential, and the server still accepts direct, unencrypted connections, so someone who holds that credential can still connect with it. To keep them out, turn on enforce mode (see "Enforce mode": every credential issued before stops working), or delete the machine while no member is online on it (see "Deleting a machine" below).

**Deleting a machine** (Monitor › Machines › the machine name menu › "Delete") makes its sign-in credential stop working and removes its keys in the same step, so they no longer open the encrypted channel. It is refused while a member is online on that machine, and the server's own machine cannot be deleted. The machine then leaves this page altogether, rather than staying as "Removed — reinstall to rejoin". A deleted machine does not come back under its old record: to use that computer again, add it as a new machine and run that machine's install command; it joins with a new key and gets no red mark.

### Yellow and red marks

- **Yellow, on a member**: it is still on the old direct connection. It moves to the channel the next time it restarts, for example after a Refocus. While its machine has not joined, the hint says "Wait for the machine to join the encrypted channel"; when you removed its machine's key, the hint says to reinstall that machine with the install command.
- **Yellow, on a machine** in Monitor › Machines: its warden has not joined. An upgraded machine joins by itself once its warden has updated, and a machine that is switched off joins when it is switched on. A machine whose key you removed does not join by itself: its hint says "This machine's key was removed; reinstall this machine with the install command", and Account security › Encrypted channel lists it as "Removed — reinstall to rejoin".
- **Red, on a machine**: a second, different key tried to register for it, or a key was presented for it after you removed its key. If that key did not come from your machine, someone else holds the machine's credential. Reinstalling the machine with a new install command from a browser that has joined replaces every earlier key of the machine with a new one and clears the mark.
- **A shield, on a machine**: the machine has joined the encrypted channel.

### Enforce mode

**Before turning it on**, "Turn on enforce mode…" opens a confirmation that lists the joined machines and browsers, and, as "Machines that have not joined and members still on the old connection (they will be cut off):", the machines that have no valid key, whether they are marked yellow or red, and the members still marked yellow. A machine marked red that still has a valid key is not in that list, because it keeps working. Use it to:

1. Check every joined machine and browser in the list, and remove any you do not recognize or no longer use (close the confirmation and press "Remove" next to it in Account security › Encrypted channel).
2. Make sure each machine you still use has joined. A machine that has not joined, for example one that is switched off and has not upgraded yet, cannot connect afterwards until you reinstall it with a new install command from a browser that has joined.

**Turning it on** works from a browser that has joined, with "Turn on enforce mode…", or on the server host:

```bash
~/.officraft/bin/ocserverd channel-enforce on
```

A browser that has not joined is refused, because turning it on from there would lock that browser out. On the server host, run the command with the same configuration the server runs with (for a second studio, the same `OC_CONFIG`); a running server follows within seconds. `~/.officraft/bin/ocserverd channel-enforce` on its own shows whether enforce mode is on.

**When it is on**:

- Every sign-in credential issued before stops working at once, including any that leaked. Joined machines and the members on them get new ones through the channel by themselves and reconnect briefly.
- When you turn it on from a browser, that browser stays signed in and the other joined browsers have to sign in again, through the channel. When you turn it on from the server host, every browser has to sign in again.
- Live event connections that do not come through the channel are closed, so members still on the old direct connection are cut off. The running server sends the assistant a message naming them and asking it to start them again; for a member on a machine that has not joined, the message asks the assistant to have you reinstall that machine first. If the server is not running when you run `channel-enforce on` on the server host, nobody is cut off at that moment and no message is sent; members that stay offline after the server starts have to be started again, by you or the assistant.
- The classic install command stops working; the "Install" window of a browser that has joined gives the new one.
- Share links keep working.
- The confirmation recommends resetting your password and two-factor authentication from this browser afterwards, and clearing push subscriptions and turning them on again, since a relay may have seen them earlier. The console does not do these for you.

Turning it on again, from the button or the command, does the same once more: every credential issued since the previous time stops working too.

**Turning it off** is only possible on the server host, so that replaced page code cannot switch the protection off:

```bash
~/.officraft/bin/ocserverd channel-enforce off
```

Run it with the same configuration the server runs with; a running server follows within seconds. Direct, unencrypted connections are accepted again; credentials that stopped working when enforce mode was turned on stay invalid.

### Joining a new browser while enforce mode is on

A browser that has not joined does not get the sign-in page while enforce mode is on. It shows "Join this browser" instead:

1. Enter your password, and the two-factor code if you use one, and press "Join". The password is not sent anywhere: it only lets the server and this browser confirm each other, with OPAQUE, a standard method for two sides to check a password without sending it.
2. The page shows "Waiting for approval" and a confirmation code.
3. On a browser that has already joined, open Account security › Encrypted channel. "Browsers waiting for approval" lists the new browser with its code. Press "Approve" only if the code is the same as on the new browser; if you did not just join a browser yourself, press "Reject".
4. The new browser moves on by itself. Joining does not sign you in: when it shows the sign-in page, sign in there as usual, with your password again (or a passkey); that sign-in already goes through the channel. A browser that is still signed in from before opens the console directly.

At most 3 browsers can wait for approval at a time, and a browser nobody approves within 15 minutes is removed and has to join again. Approval needs a browser that has already joined; with none left, turn enforce mode off on the server host, sign in once in a browser (that joins it), and turn enforce mode on again.

Password joining uses `channel-opaque.key` in the same folder as the database, together with a record the server makes from your password. The record is made when you set your password on a new installation, at your first password sign-in after an upgrade, and again whenever you change the password in the console. `ocserverd set-password` on the server host takes effect when the server restarts. Until then the old password still signs in and still joins a browser; after the restart, password joining is unavailable until you sign in once with the new password, in a browser that has already joined or while enforce mode is off.

A browser that has no Ed25519 keys, or cannot store its key, cannot join; while enforce mode is on, it cannot open the console.

---

## Related pages

- [Use it on your phone](mobile.md)
- [Give members your account keys (secrets)](secrets.md)
- [Send outside events to members automatically (webhooks)](webhook.md)
- [Settings](settings.md)
- [Troubleshooting and FAQ](troubleshooting.md)
