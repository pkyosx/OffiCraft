# Protect your studio

After reading this page, you can control who gets into the console, prepare before opening access from your phone or from outside, know what the encrypted channel and signed updates protect and what they do not, and know which keys and files you need to keep safe.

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

**Each passkey only works on the address it was added on.** If you open the console at different addresses (for example the forwarded HTTPS address and `http://localhost:7755`), add a passkey on each address separately. Passkeys cannot be used when you open the console through an IP address such as `http://127.0.0.1:7755`; open it through the `localhost` address instead. Both addresses open the same studio. A console opened from OffiCraft's official page can use the passkey of the station's address too: see "Signing in with a passkey from the page".

While encryption is enforced, a passkey also joins a new browser to the encrypted channel and signs it in (see "Joining a new browser while encryption is enforced"), so a passkey counts for as much as your password and two-factor code together there.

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

Take `officraft-attachments.db` from the same folder along too: it holds the content of all attachments, and backups do not include it. Without it, conversations and tasks are there but no attachment opens.

Take `channel-identity.key` and `channel-opaque.key` along as well; backups do not include them either. `channel-identity.key` is the server's identity in the encrypted channel (the encrypted connection that machines and browsers use to reach the server): every machine and browser that has joined it remembers the server's public key and refuses a server with a different one. So once machines or browsers have joined, a server that starts without this file does not make a new one, and a server that finds it damaged never replaces it. It keeps the encrypted channel off for every machine and browser, including ones that have not joined yet, until the file is back in that folder and the server has been restarted (the server reads it only when it starts). `channel-opaque.key` lets a new browser join the encrypted channel with your password while encryption is enforced (the setting that makes the server accept only the encrypted channel); a server without it makes a new one when it starts, and joining with the password works again after your next password sign-in.

For the steps to back up and restore the database, see "Backup and restore" in [Troubleshooting and FAQ](troubleshooting.md). For adding, editing, and deleting secrets, and how members fetch them, see [Give members your account keys (secrets)](secrets.md).

---

## Signing keys

Signing keys are what OffiCraft uses to prove that sign-ins and share links are valid. Your sign-in, the sign-ins of members and machines, and the links copied from the share icon on files and comparisons are all checked against a signing key.

If you suspect a sign-in or a share link has leaked:

1. Turn on "Developer mode" in **Settings › Advanced settings**, go to the "Signing keys" card in **Settings › Security settings** and press "Create a new key". The new key takes over immediately, and nobody who is signed in is signed out.
2. Wait until every machine has come online at least once, so that it switches to the new key.
3. Press "Remove" next to the old key.

**Removing cannot be undone and takes effect immediately**: every sign-in and share link signed with the old key stops working, and people holding those links are not notified. Machines that have not yet switched to the new key are disconnected immediately. So before removing, make sure every machine has come online.

**After encryption has been enforced** (the setting that makes the server accept only its encrypted channel), these steps reach only what was signed since then. Enforcing encryption takes every older key off the card: sign-ins signed with them stop working at once, but share links made with them keep working, and those keys can no longer be seen or removed anywhere. A share link made before encryption was enforced therefore cannot be stopped from the console.

For a description of the Signing keys card, see "Security settings" in [Settings](settings.md). For how long your browser login, member logins and machine logins stay active, see the same "Security settings" section.

## Signed updates

Every official release is signed: OffiCraft adds a proof, made with a private key that only its release process has, that it published these exact files. The matching public keys are built into the programs already on your computers, so the check does not depend on the place a file was downloaded from. There is no setting that skips it.

- **The server** checks a new version before it installs it, both for automatic updates and for "Update to latest".
- **The warden on each machine** checks the programs the server offers before it replaces itself or ocagent. A warden you built from source does not check, because a server built from source has no signature to offer.

A version that does not pass is not installed. The server or the machine keeps running the version it has, and the Assistant tells you. For a release whose signature file is missing, the message comes after an hour, because the files may still be uploading.

**What this stops**: someone who gets access to the OffiCraft release page and replaces files there or publishes a version of their own, an old version passed off as a new one, and a warden or ocagent replaced on its way from the server to a machine.

**What this does not stop:**

- **The first installation, and installing again with the install command.** The install command does not check signatures: the script comes from the same release page as the files, so whoever can replace the files can replace the script too. After a message says that a version did not pass the check, installing it with the install command would install the very files that were refused.
- **The first warden of a new machine.** The script and the program both come from your server.
- **Someone who already controls your server.** The server can start members and run commands on every machine without replacing any program.
- **Someone who can change OffiCraft's source code.** What they add is signed with the next release.
- **An older signed version offered to a machine.** Machines accept it, so that you can go back to an earlier version of the server.

A server or machine that has not been updated for a very long time may know only signing keys that OffiCraft no longer uses. It then refuses every new version, and only installing again with the install command brings it up to date.

---

## Encrypted channel

The encrypted channel is a second layer of encryption between the server and the machines and browsers that use it. It runs inside the connection you already have and ends inside the server itself, so a relay in between (a service that passes your traffic on, such as a Cloudflare tunnel or a CDN) carries only encrypted bytes, even when the relay removes the HTTPS layer and can read what is inside it. The two ends recognize each other by keys OffiCraft keeps itself, not by the relay's certificate: the server by `channel-identity.key` in the same folder as the database, and each machine and browser by a key of its own that never leaves it.

A machine or browser **joins** once before it uses the channel: it remembers the server's public key, and the server records the machine's or browser's public key. **Enforcing encryption** makes the server accept nothing but the encrypted channel. On a new installation encryption is enforced automatically (see "After an upgrade, and on a new installation"); on an upgraded one it is not enforced until you enforce it.

### What the channel protects on machines

Once a machine has joined, everything its warden (the program on each machine that runs the members for OffiCraft) sends to the server goes through the channel: its live event connection, heartbeats, command results, credential renewal, and self-updates. Members started on that machine after it joined do not call the server directly. `ocagent` and the member's tools send their requests to the warden's local entry, an address on the machine itself (`127.0.0.1`) that only accepts requests carrying a secret the warden hands to the members it starts, and the warden passes them on through the channel. That covers chat messages, reply cards, tasks, secrets fetched with `ocagent secret`, and the member's credential.

A relay sees that the machine keeps a connection open to `/api/channel`, when data goes through it, and how much. It cannot read or change the requests, and it cannot send a request in the machine's name.

On a machine, a relay can still read:

- The requests of members started before the machine joined. They keep their direct connection until they restart, and carry a yellow exclamation mark until then.
- The request with which an upgraded machine joins: the warden sends its new public key together with its existing machine credential, before the channel exists.
- What the classic install command (the one a browser that has not joined is given) sends and downloads. The install command a joined browser gives you downloads the install script and the warden outside the channel too, so a relay can read both; they hold no secrets. The warden trusts only this server's key and sends the one-time join code only inside the channel. For what a relay could change during an install, see "What the channel does not protect".

### What the channel protects in a browser

A browser joins by itself after you sign in. The console's background worker (a part of the console that runs in the browser alongside the page) makes a key for this purpose and keeps it; the key cannot be copied out of the browser, and the page itself never holds it. From then on, the background worker sends every request the console makes to the server through the channel: sign-ins, chat, tasks, secrets, attachments, and the live event connection. If the channel cannot open, the console shows a page saying so and sends nothing unencrypted. While the console is open, it also keeps checking the answers to most of its signed-in requests: when one did not come back through the channel (the background worker no longer handles the page, for example after it was replaced while the page was open), that request has already reached the server without the channel. From then on the console sends nothing that carries your sign-in until the page reloads, and reloads itself, which brings it back on the channel without signing in again (with something not yet sent on the page, it asks you to reload instead). If the same happens again on the page that reload opened, the console does not reload again and shows "The console did not load" instead. If this browser was removed from the channel in another tab, the console carries on without the channel, like a browser that has not joined.

This protection holds as long as the console's page code is the code the server sent. The page code itself (the HTML, the scripts, and the background worker) is loaded the usual way, through your forwarding, and nothing checks it, unless you open the console from OffiCraft's official page, which checks it before running it (see "Opening the console from OffiCraft's official page").

In a browser, a relay can still read:

- What a browser sends before it has joined. While encryption is not enforced, that is the sign-in itself, including your password, and the first requests right after it; and in a browser that is already signed in when the server is upgraded, the requests from its first load of the upgraded console until it has joined, a moment later.
- Share links opened in a browser that has not joined, by you or by anyone you gave them to.

### What the channel does not protect

- **The console's page code.** Someone who can change what your relay delivers can replace the console's page code, and the replaced code can read the password you type and everything the console shows. The encrypted channel alone does not stop this; opening the console from OffiCraft's official page does (see "Opening the console from OffiCraft's official page").
- **The install of a new machine, while it runs.** The install command downloads the install script and the warden through your relay, outside the channel. The script checks the warden against the SHA-256 it holds, but nothing checks the script. A compromised relay could replace both, run its own program on the new computer, and use the join code in the command. Once a machine installed with the genuine script and warden has joined, what it sends to the server is protected as described above. Installing through an address that does not pass through a relay avoids this: the command uses the address you opened the console at (see "Adding a second machine" in [Install, upgrade, and uninstall](install.md)).
- **Share links.** They keep working while encryption is enforced, for anyone who has them, and their content passes the relay readable when they are opened in a browser that has not joined. A share link made before encryption was enforced can no longer be stopped by removing a signing key: enforcing encryption keeps the signing keys of that time for share links only, out of sight in the console, and every later time encryption is enforced adds the keys of its own time.
- **Webhook endpoints.** Outside services send their events to the webhook address directly, readable to the relay.
- **AI tools connected via MCP.** A tool such as the Claude app reaches the server directly, also while encryption is enforced. What it reads and what you say through it, including the files it gives you a link to, is readable to the relay, and to the company that runs the tool. See [Talk to members from the Claude app (Connect via MCP)](ai-tools.md).
- **The server host itself.** Anyone who can run commands on the computer the server runs on can stop enforcing encryption with `ocserverd channel-enforce off`, just as they can reset your password; that includes a member running on that computer.
- **Traffic analysis and outages.** A relay still sees when and how much data goes between each machine or browser and the server, and it can slow down or cut the connection.
- **What was taken before encryption was enforced.** Until then, a browser joins on the strength of your sign-in credential alone, and an upgraded machine on the strength of its machine credential alone. Someone who copied one of those from the relay could register a key of their own, and that key stays valid after encryption is enforced. A machine has only one key: when a second key tries to register for it, the machine gets a red exclamation mark, and the console does not offer "Enforce encryption" until that machine has been reinstalled or deleted. For browsers, if you think your sign-in may have been copied, run `ocserverd channel-browser-reset` on the server host once encryption is enforced (see "When a device is lost"): every browser then joins again with your password or a passkey.

### After an upgrade, and on a new installation

In both cases, the server creates `channel-identity.key` when it starts and finds none while no machine or browser has joined yet.

- **After an upgrade**, each machine joins by itself the first time its upgraded warden starts, without anything for you to do. A browser that is signed in joins the first time it loads the upgraded console, and a browser that signs in later joins right after signing in. Members that were already running keep their direct connection and show a yellow exclamation mark until they restart; a Refocus, a handover, or any later start moves them to the channel. Encryption is not enforced until you enforce it. Joining a new browser with your password while encryption is enforced needs a record the server makes from your password: entering your password to enforce encryption in the console makes it, and so does signing in with your password after the upgrade (a passkey sign-in does not). Joining with a passkey does not need that record: it works as soon as encryption is enforced, at an address where a passkey was added.
- **On a new installation**, the server's own machine joins as its warden is installed, the browser you set the password in joins as soon as you are signed in, and each machine you add joins as it installs, when you copy its install command from a browser that has joined. Encryption is enforced automatically a moment after the browser you set the password in joins, if by then nothing else is left on a direct connection: as soon as that browser sends its requests through the encrypted channel, it asks the server through the channel to enforce encryption, and it stays signed in. The new sign-in the server hands back then never crosses an unencrypted connection. A browser that cannot join does not enforce it. If something is still on a direct connection, or if the server started less than 2 minutes earlier and has not yet seen a member that should be online, encryption is enforced automatically later: a browser that has joined, with the console open, asks the server again once every machine and member is on the encrypted channel (at most once a minute), and so does any browser that joins later. Enforcing it automatically asks for no password. You can also enforce it yourself (see "Enforce encryption"). After `ocserverd channel-enforce off` it is no longer enforced automatically, whether or not it had been enforced before: it stays not enforced until you enforce it. A machine installed with the classic install command (the one a browser that has not joined is given) joins too, while encryption is not enforced: by itself, the first time its warden starts, the same way as after an upgrade. Joining a new browser with your password works from the moment you set the password.

### End-to-end protection

Open it from the avatar menu › End-to-end protection. It has these rows:

- **Channel encryption**, which says "Encryption enforced" or "Not enforced". Its page is described below.
- **Website signature**, which says "On" or "Off". It is where you turn on opening the console from OffiCraft's official page (see "Opening the console from OffiCraft's official page"). It is shown only while "Developer mode" (in Settings › Advanced settings) is on, while the switch on its page is on, or in a console opened from the official page.

Only you can change anything here.

On "Channel encryption", the page title is also the back button. The ⓘ beside it says: "Your connection may pass through a relay service such as Cloudflare or Tailscale. Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server, so the relay service can't read it. Machines join by themselves once they're online and up to date; members join when you refocus them. When all have joined, press Enforce encryption." When this browser's requests go through the encrypted channel, a green shield sits beside the title ("This browser uses the encrypted channel"). Below the title, one line says "Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server. Relay services such as Cloudflare and Tailscale can't read it."

When this page needs a reload to use the channel (this browser has not joined yet, its join failed, the channel did not start, the page is not handled by the console's background worker, or the page stopped going through the channel), there is no green shield; instead a row "This browser  Needs reload" with a yellow triangle and a "Reload" button appears.

Below that, the page shows exactly one of:

- **"Encryption enforced"** with a green check, once encryption is enforced. There is no button: encryption cannot stop being enforced from the console.
- **"Waiting for:"**, while encryption is not enforced and something has not moved to the encrypted channel yet, followed by just the names: machines with a machine icon, members with a person icon. Hover over (or tap) a name to see why it is waiting: for a machine, one of the hints described under "Yellow and red marks" below; for a member, "Refocus this member to move it to the encrypted channel" or "Wait for the machine to join the encrypted channel". A machine whose warden has never connected to the server is not listed: its first install joins it. Below the names, the button "Help them join" sends the assistant a message listing what is left and how to move each one, and a dialog says "Handed over to Mira: help them join the encrypted channel. When all of them have joined, Mira will tell you in chat." (with the assistant's name as the roster shows it). The assistant is asked to Refocus each member listed, without interrupting a member in the middle of its work (if the member has a task in progress, the assistant first asks it to say when it can stop, and refocuses it only after it answers), and to restart itself if it is one of them. A machine that has not joined joins by itself once its warden runs the current version and reaches the server, so the assistant updates the warden of each such machine that is online and asks you to switch on the ones that are off. A machine with a key conflict or revoked keys joins only when its warden is installed again with a new install command, which only you can generate, so the assistant asks you to do that, or to delete a machine you no longer use. The server's own machine is the exception: the assistant can reinstall it by itself. When everything has moved, the assistant tells you that encryption can now be enforced. Pressing the button again while the list is the same sends nothing ("Mira is already handling this: help them join the encrypted channel. The list has not changed since, so nothing more was sent.") until the server restarts. With no assistant on the roster there is no button; the page says "There is no assistant on the roster." instead. There is no "Enforce encryption" button while anything is listed.
- **"Enter your password again to turn on enforced encryption."**, with a password field and the button "Enforce encryption", while encryption is not enforced, everything is on the encrypted channel, and this browser's requests go through the channel (see "Enforce encryption").
- **"New browsers can't join with the password right now, so encryption can't be enforced yet. Fix it on the server host; the server's startup log says why."**, with no field and no button, in the same case when the server cannot use `channel-opaque.key` (see "The server log mentions channel-opaque.key" in [Troubleshooting and FAQ](troubleshooting.md)).
- **"Enforce encryption from a browser that uses the encrypted channel."**, with no button, in the same case when this browser's requests do not go through the channel: it needs a reload, or it is a browser that cannot join at all.

On a server that cannot use its `channel-identity.key`, the page says "The encrypted channel is disabled on this server (no identity key)." while encryption is not enforced.

The server key fingerprint (a string computed from the server's public key, used to compare keys) is not shown under End-to-end protection. A browser shows the fingerprint it remembers in one place only: on "The console did not load", when the server presents a key different from the one the browser remembers (see the section on "The console did not load" in [Troubleshooting and FAQ](troubleshooting.md)). The install command a joined browser gives you also carries the server's key fingerprint (see [Install, upgrade, and uninstall](install.md)). On the server host, `~/.officraft/bin/ocserverd channel-enforce` prints it, together with whether encryption is enforced.

**Deleting a machine** (Monitor › Machines › the machine name menu › "Delete") makes its sign-in credential stop working, revokes its encrypted-channel keys in the same step, and closes the connections it has open at once, including its warden's live event connection. It is refused while a member is online on that machine, and the server's own machine cannot be deleted. If the warden on that computer is still running, the server refuses its key the next time it connects; it then stays offline, also after a restart, and does not fall back to the direct connection. A deleted machine does not come back under its old record: to use that computer again, add it as a new machine and run that machine's install command; it joins with a new key.

### Yellow and red marks

- **Yellow, on a member**: it is still on the old direct connection. It moves to the channel the next time it restarts, for example after a Refocus. While its machine has joined, the hint says "Refocus this member to move it to the encrypted channel"; while it has not, the hint says "Wait for the machine to join the encrypted channel".
- **Yellow, on a machine** in Monitor › Machines: its warden has not joined. While encryption is not enforced, it joins by itself once its warden runs the current version and reaches the server: an online machine once its warden has updated ("Wait for this machine's warden to upgrade and join the encrypted channel"), a machine that is switched off when it is switched on ("It joins the encrypted channel automatically once it is switched on"). While encryption is enforced, it cannot join by itself, and the hint says "Encryption is enforced, so this machine cannot join by itself; install it with a new install command (Install in its menu, Reinstall while it is online)".
- **Red, on a machine, with "This machine's keys were revoked; reinstall it with a new install command"**: the machine had joined, and every key it had was revoked, for example with `ocserverd channel-browser-reset --all`. Its warden stays offline and does not join by itself, and the server does not let it register a new key with its old credential. Avatar menu › End-to-end protection › Channel encryption lists it under "Waiting for:" and does not offer "Enforce encryption". Reinstall it with a new install command from a browser that has joined.
- **Red, on a machine, with "Reinstall this machine with the install command"**: a second, different key, or a key that belongs to another machine or a browser (also one revoked there), tried to register for it. A machine whose own keys were revoked keeps the "revoked" mark when its warden tries again. If that key did not come from your machine, someone else holds the machine's credential. While the mark is there, the avatar menu › End-to-end protection › Channel encryption lists the machine under "Waiting for:" and does not offer "Enforce encryption". Reinstalling the machine with a new install command from a browser that has joined replaces every earlier key of the machine with a new one and clears the mark.
- **A shield, on a machine**: the machine has joined the encrypted channel ("This machine has joined the encrypted channel").

### Enforce encryption

**In the console**: the button "Enforce encryption" appears in the avatar menu › End-to-end protection › Channel encryption once every machine and member is on the encrypted channel. Above it is a field for your current password; the button cannot be pressed while the field is empty. The password is asked for every time, also if you have just signed in with it or otherwise only use passkeys; a two-factor code is not. With the right password, encryption is enforced at once, you stay signed in, and from then on a new browser, or another address such as `http://localhost:7755`, can join with that password. With a wrong one, nothing is enforced and the page says "That current password is wrong". If the server cannot store what joining with the password needs, encryption stays not enforced and the reason shows under the button. The button is offered only in a browser whose requests go through the encrypted channel, because enforcing encryption from a browser that has not joined would lock that browser out. If something has left the encrypted channel since the page was loaded, encryption stays not enforced and the page shows "Waiting for:" again. For two minutes after the server starts, until the members that were online have reconnected, the server cannot yet tell whether they are on the encrypted channel: "Enforce encryption" is then refused, and the server's reason shows under the button; it starts with "the server has just started and has not seen these members reconnect yet" and names the members. Try again once they are online, or after the time it names. Pressing "Enforce encryption" while encryption is already enforced changes nothing.

**On the server host**:

```bash
~/.officraft/bin/ocserverd channel-enforce on
```

For a second studio, run the program in that studio's folder, for example `~/.officraft-lab/bin/ocserverd` (see [Install, upgrade, and uninstall](install.md)). The command returns once the running server follows, normally after about 2 seconds. When no server answers, it returns at once, and the setting applies the next time the server starts. If it warns that the server did not follow, restart the server. Unlike the console, it does not wait until everything has moved: it prints the machines that have not joined and are cut off, and the members that run on them. It also asks for no password: when new browsers cannot join with the password yet, it enforces encryption all the same and prints a warning with what to do. Running it while encryption is already enforced changes nothing and says so: the signing key stays and every credential keeps working. To make every credential issued so far stop working, run `ocserverd channel-enforce off` and then `ocserverd channel-enforce on`.

**Once encryption is enforced**:

- Every sign-in credential issued before stops working at once, including any that leaked. Joined machines and the members on them get new ones through the channel by themselves and reconnect briefly.
- Only the encrypted channel is accepted; old direct connections are refused.
- When you enforce it from a browser, that browser stays signed in and the other joined browsers have to sign in again, through the channel. When you enforce it from the server host, every browser has to sign in again.
- Live event connections that do not come through the channel are closed. After enforcing it from the console there are none left from machines or members; after `channel-enforce on` on the server host, members still on the old direct connection are cut off. One whose machine has joined shows as offline, then as waking, for a few minutes while its old session gives up, and the server then starts it again through the encrypted channel by itself; one whose machine has not joined stays offline until that machine is installed again with a new install command.
- The classic install command stops working; the "Install" window of a browser that has joined gives the new one.
- Share links keep working.

**Stopping enforcement** is only possible on the server host, so that replaced page code cannot switch the protection off:

```bash
~/.officraft/bin/ocserverd channel-enforce off
```

Like `on`, it acts on the studio whose program you run and returns once the running server follows. Direct, unencrypted connections are accepted again; credentials that stopped working when encryption was enforced stay invalid. On a new installation, encryption is then no longer enforced automatically.

If you allowed a console page on another web address, the command turns that page off too, removes the browsers that joined from it from the encrypted channel, and signs them out. Browsers that joined at your server's own address, machines, and members stay signed in.

### Joining a new browser while encryption is enforced

A browser that has not joined does not get the usual sign-in page while encryption is enforced. It gets the sign-in page a browser that has not joined yet sees: it looks and works like the usual one, and signing in there also joins this browser to the encrypted channel. Joining this way exists only while encryption is enforced (while it is not, a browser joins when you sign in). There are two ways to join.

**With the password**:

1. Enter your password, and the two-factor code if you use one, and press "Sign in". The password is not sent anywhere: it only lets the server and this browser confirm each other, with OPAQUE, a standard method for two sides to check a password without sending it.
2. The browser joins, reloads, and opens the console, signed in. Everything from then on goes through the channel.

**With a passkey**: press "Sign in with a passkey" and confirm in the dialog the browser shows, as on the usual sign-in page. It asks for neither the password nor the two-factor code. The browser joins, reloads, and opens the console, signed in. The button is there while encryption is enforced at an address that can use a passkey (not an IP address such as `http://127.0.0.1:7755`), in a browser that can use passkeys, whether or not a passkey was added there; the passkey has to be one added on this same address (see "Passkeys"), and without one the browser's own dialog says so. Joining with a passkey does not need the password record described below, so it also works when password joining is not ready yet.

The two ways differ in what the browser can check:

- **The password join confirms the server.** Only your server holds the record made from your password, so someone in between who answers with a server key of their own cannot complete the join.
- **The passkey join cannot confirm the server.** The passkey proves you to the server, not the server to the browser: a browser that has not joined has nothing to compare the server key with, and takes the one it is shown. Someone in between who can answer the join with a key of their own makes this browser join them instead of your server. They do not get into your server that way: the passkey's answer is bound to this browser's key and to the server key it was shown, so it is no use to your server. But the browser then trusts them, so what you send in it later, a password sign-in or a passkey sign-in included, reaches them first. If they stop doing it, the browser shows "The console did not load" with a server key different from the one it remembers. When you cannot trust the forwarding in between, join with the password.
- **Anyone with one of your passkeys can join a browser.** A passkey also comes with the device it is on and, for a synced passkey, with the account it is synced through (for example iCloud Keychain or Google Password Manager). Delete a passkey whose device or account you lost.

After every join, with the password or with a passkey, the assistant gets a chat message with the time, which way was used, the name the browser gave for itself (shortened, and not checked by anyone) and its key, and asks you whether it was you. If it was not, run `ocserverd channel-browser-reset` on the server host (see "When a device is lost") and change your password, or delete the passkey that was used. A browser that joins when you sign in while encryption is not enforced, and the first browser of a new installation, are not reported.

A sign-in page or first-run setup page that was opened before encryption was enforced does not send the password or a passkey sign-in on the direct connection either. "Sign in", "Sign in with a passkey" and "Get started" first check whether the server now accepts only the encrypted channel; if it does, the page reloads instead of sending, and a browser that has not joined then shows the sign-in page a browser that has not joined yet sees. "Go to sign in" on the setup page always reloads. When the check gets no answer from the server, the password is sent as before.

Joining asks for the same password and two-factor code as signing in, so anyone who knows them can join a browser, just as they could sign in. It differs from signing in in one way: the browser finds out whether the password it tried is right before the join is complete, so someone guessing your password on this page learns each answer without completing a join, and without a two-factor code a right guess lets them in. The server therefore counts every join as soon as it is started, and takes it back when the join gets past the password. When the joins not taken back reach 5 within 15 minutes or 20 within 24 hours, the assistant gets a chat message that says which of the two it was, how many, and when the first and the last of them were started (to the minute, in UTC), and asks you whether those attempts were yours. A join you start yourself counts too until you have entered the right password, so a few mistyped passwords followed by the right one can also bring the message. At most one message is sent every 15 minutes, and joins started in between are added to the next one. If they reach 5 within 15 minutes or 20 within 24 hours before the 15 minutes are up, that message is sent as soon as the 15 minutes are up, even if nobody starts another join, as long as the joins among them that are still not completed by then are enough to have reached one of the two at some point in those 15 minutes. Joins completed by then no longer count, so if enough were completed that the rest never reached either, nothing is sent then, and the message comes with the join that brings them to one of the two. A join where the password was right and the two-factor code wrong is not counted here: it brings the sign-in alert instead, which says your password is known to someone. The count is kept only while the server runs. If they were not, change your password, and turn on two-factor authentication if you have not.

If encryption stops being enforced while the sign-in page a browser that has not joined yet sees is open, pressing "Sign in" or "Sign in with a passkey" shows "This station does not need a join right now. Reload the page and sign in." with a "Reload" button: reload, and sign in on the usual sign-in page instead.

Password joining uses `channel-opaque.key` in the same folder as the database, together with a record the server makes from your password. The record is made when you set your password on a new installation, at your first password sign-in after an upgrade, whenever you change the password in the console, whenever you enter it to enforce encryption there, and when you reset it with `ocserverd set-password` on the server host. That reset takes effect when the server restarts. Until then the old password still signs in, but no browser can join with a password; after the restart, the new password signs in and joins browsers. If `channel-identity.key` or `channel-opaque.key` is missing or unreadable when you run `ocserverd set-password`, it stores only the password, and password joining is then unavailable until you sign in once with the new password, in a browser that has already joined or while encryption is not enforced.

A browser that has no background worker or no stored site data, has no Ed25519 keys, or cannot store its key, cannot join, and it cannot sign in either, whether or not encryption is enforced: the sign-in page says "This browser can't use the encrypted channel. Use another browser." (see "A browser's stored data was cleared" in [Troubleshooting and FAQ](troubleshooting.md)).

### Opening the console from OffiCraft's official page

Its switch is shown only after you turn on "Developer mode". Signing in from the page has not been tested on a real iPhone yet.

Normally a browser loads the console's program through your tunnel, outside the encrypted channel. Whoever controls the tunnel could replace that program, and the replaced program could read your password and everything on the screen. With this setting on, you can open the console from OffiCraft's official page instead, which does not run a replaced program.

The official page is hosted on GitHub (GitHub Pages). It is small and hardly ever changes. It asks for your station's address, downloads the console from your station, and checks its **signature** before it runs any of it. A signature is a mark that only the holder of a private key can make and that anyone can check. OffiCraft signs the console of every release, and the page holds the public keys to check it with. When a file is not exactly the one that was released, the page does not run it. The sign-in page, the encryption, and the console itself all belong to your station's version, so one page opens stations of different versions.

The console's files still pass through the tunnel, and whoever controls it can read them. They are the same for every station of that version and contain nothing of yours. Signing in does not send your password, and what you do in the console goes through the encrypted channel.

It does not protect against:

- **Whoever can publish to that page.** They can change the page that does the checking. That is the OffiCraft project, whose releases your server already runs.
- **Whoever makes the releases.** The signature proves that OffiCraft released this console, not that the release has no faults.
- **The server itself.** It holds your studio's data. Whoever controls it can read and change that data, and so what the console shows.
- **Something in between that holds back updates.** It can keep a browser on the version it already has. To a browser that has never opened this station from the page, it can hand an older version that OffiCraft really released.
- **Browsers that open the station's own address.** That address keeps working, and nothing checks the program it loads through the tunnel.

**Who should use it**: you reach the console through a tunnel or another relay run by someone else, and you do not want to have to trust them with the console's program. **Who does not need it**: you open the console only on the server's own computer, or you are content to trust your tunnel.

**Turning it on and opening the page**

1. Enforce encryption first (see "Enforce encryption"). Until then the switch cannot be pressed.
2. Turn on "Developer mode" at the bottom of **Settings › Advanced settings**. You can turn it off again afterwards: the switch in the next step stays visible while it is on.
3. Open the avatar menu › End-to-end protection › Website signature and turn on "Open the console from the official page". It asks no question: turning it on disconnects nobody.
4. Press "Open OffiCraft's official page" under the switch. The page opens in a new tab. What it shows depends on this browser:
   - If it has not used the page before, the address you are using for the console now is filled in. Go on with step 5.
   - If it already uses this station from the page, the console or its sign-in page opens. Skip step 5.
   - If it uses another station from the page, you are asked whether to change. "Change station" removes what the browser kept for the other station (see "Using another station" below) and fills in this one's address; go on with step 5. "Cancel" keeps the other station.

   If you turned the setting on at `http://localhost:7755`, that address works only on that computer; on another device, open the page and enter the address you use from outside.
5. Check that the browser's address bar shows `pkyosx.github.io/OffiCraft` and that the station address is yours, then press "Connect". The page downloads the console and checks it, and your station's sign-in page opens.

   If the station is on this computer (`http://localhost…`), on your home or office network, or on a private network such as Tailscale, the browser may ask whether this page may connect to your local network or to apps on this device. Allow it: without it the page cannot reach the station. The permission counts for every page at the same web address (everything under `pkyosx.github.io`), and you can take it back in the browser's settings for the page. If you miss the question or refuse it, see "Can't reach this station" in [Troubleshooting](troubleshooting.md).
6. Enter your password, and the two-factor code if you use one, and press "Sign in"; or press "Sign in with a passkey" if the page shows it (see "Signing in with a passkey from the page" below). The browser joins the encrypted channel and opens the console.

From then on, open the page's address (bookmark it), not the station's. It opens the station you connected to last, in the version the station runs now. A link in the console that only the station's own address can open is not opened from here, and a message says so.

**Signing in with a passkey from the page**

The page uses the passkey you added at the station's own address; you do not add another one. While the setting is on, the station tells the browser that `pkyosx.github.io` may use its passkeys.

- **The browser** has to support using a passkey from a related address, and say so. With the other functions the console uses from the page, that means Chrome or Edge 137 or later, Firefox 152 or later, or a recent Safari. Signing in this way has been tried in Chrome only so far, not in Firefox, Safari or on a real iPhone. If your browser does not support it, the page shows no passkey button; sign in with the password.
- **The station's address** has to be `https://` without a port number, because the browser asks the station at that address whether the page may use its passkeys. At `http://localhost:7755`, or at an address with a port, the button can be shown but the sign-in fails; use the password.
- **Other sites under the same web domain can ask for it too.** What the station allows is a domain, not one page: while the setting is on, any site under `pkyosx.github.io` can ask your browser for this passkey, and the browser's dialog names your station's address. Confirm the dialog only when you pressed the button yourself on `pkyosx.github.io/OffiCraft`.
- **For the first sign-in in a browser, the password protects better.** Joining with a passkey does not confirm the server (see "Joining a new browser while encryption is enforced"). If you use the page because you do not want to trust your tunnel, join with the password; after that, signing in with the passkey goes through the encrypted channel to the server the browser remembers.

"Passkeys" is not in Account security in a console opened from the page: add and delete passkeys at the station's own address.

**Using another station**

In a console opened from the page, open the avatar menu › End-to-end protection › Website signature and press "Change station". On the sign-in page, press "Change" beside the station's address. After you confirm, the page with the address field opens; the old address stays in it until you enter another one.

This deletes, in this browser only, the encrypted-channel key for that station, your sign-in, document comments you have not sent, and what the browser remembered about how you used that station: the last chat, folded groups in the member list, and the theme. Send your comments first; they cannot be brought back. Nothing on the station itself is deleted. To use it again, enter its address and sign in again.

Entering another station's address on the page itself, without "Change station", does not ask first. It deletes the unsent comments and what the browser remembered about the last station too, but keeps that station's encrypted-channel key and your sign-in there.

**Turning it off**

This disconnects every browser that joined from the page, and the console asks you to confirm first. If the browser you are using is one of them, the confirmation says so. Browsers that opened the station's own address are not affected.

- After you turn it off, the page can still show your station's sign-in page, but nobody can sign in there. Turn it on again from the station's own address (with "Developer mode" on, or the switch is not shown); every browser then has to join again by signing in.
- `ocserverd channel-enforce off` on the server host turns this off as well. Enforcing encryption again does not turn it back on.

**What still works after you turn it off**

What you did in the console while using the page stays:

- Machines you added stay connected. An install command you copied works once, for up to 10 minutes after you copied it.
- Members you added stay, and keep their own sign-ins.
- Share links you made keep opening.

**If you think someone tampered with the page**, they may have done these things in your name, and may know your password:

1. Turn the setting off.
2. Open the console at the station's own address and change your password (Account security › Change password). Under Account security › Passkeys, delete any passkey that is not yours.
3. Under Monitor › Machines, delete every machine you did not add (the machine name menu › "Delete"). If members are online on it, stop them first.
4. Under Settings › Roles, delete every role you did not add; its member leaves with it. For an outsource member you did not ask for, drop its task.
5. The console has no list of share links. To stop them, create a new signing key and remove the old one, as described under "Signing keys" on this page. This stops every share link made since encryption was enforced, yours too.

**Known limits**

- **A station that goes back to an earlier version is refused.** A browser that has used a newer version of this station from the page does not open an older one, because an older version can have security problems that were already fixed. The page has no way to skip this. Open the station's own address, or update the station again.
- **The station has to run a version with a signed console.** Official releases have one. A station installed from source does not, and opens only at its own address.
- **All sites under the same web domain share the browser's storage.** Another site under `pkyosx.github.io` could read this console's sign-in from your browser; the official page is meant to be the only one there.
- **The station recognizes only the domain, not the path.** Another page on the same domain can also join a browser, but it still needs your password or your passkey.
- **A new version of the page itself waits until all its tabs are closed.** Until then, the browser keeps using the earlier one. This is about the page only: a new version of your station opens the next time the page loads.
- **Passkeys work from this page only in some browsers, and cannot be added there.** See "Signing in with a passkey from the page" above.
- **There are no push notifications.** The bell is not shown there. To get them, turn them on in a console opened at the station's own address.
- **HTML and PDF files are not shown.** Download the file to open it.

**If you change OffiCraft itself**

The page refuses a console you changed, because OffiCraft did not sign it. To open your version from a page, you need signing keys of your own, a page that holds their public halves, and a station built with your private key and your page's address. The [developer guide](https://github.com/pkyosx/OffiCraft/blob/main/docs/dev/README.md) says how. Without them, your station works as usual at its own address.

For the messages the page can show, see "The console opened from OffiCraft's official page shows a message" in [Troubleshooting and FAQ](troubleshooting.md).

### When a device is lost

If a phone or computer that had the console open is lost, revoke the browsers' keys on the server host:

```bash
~/.officraft/bin/ocserverd channel-browser-reset
```

It revokes the encrypted-channel key of every browser; machine keys and your password stay. For a second studio, run the program in that studio's folder. Then restart the server: until then, a live event connection those keys already have open keeps going, although every new request with them is refused. The next time a browser you still use loads the console, it shows "The console did not load", saying that the station no longer accepts its key; press "Join again". While encryption is not enforced, a browser whose sign-in is still valid joins again with a new key by itself, and otherwise when you sign in. While encryption is enforced, it joins by signing in with your password or a passkey on the sign-in page a browser that has not joined yet sees. When encryption is enforced and this station cannot join a browser by password yet, the command's output says so and how to let a browser in.

If the lost device holds one of your passkeys, delete that passkey as well (Account security › Passkeys): while encryption is enforced, it can join a new browser on its own.

While encryption is not enforced, this alone does not keep the lost device out: its sign-in still works, and with it the device joins again. Change your password as well, which makes every earlier sign-in stop working, or enforce encryption.

`ocserverd channel-browser-reset --all` also revokes every machine's key. Every machine then stays offline until it is installed again with a new install command (Monitor › Machines › "Install"), and with no key left, the server can make a new `channel-identity.key` at startup if the file is missing (see "The server log says the encrypted channel is disabled" in [Troubleshooting and FAQ](troubleshooting.md)).

For a machine whose encrypted-channel files are lost or cannot be read, see "A machine is offline and its warden log says it cannot read its channel files" in [Troubleshooting and FAQ](troubleshooting.md); for a browser whose stored data was cleared, see "A browser's stored data was cleared" on the same page.

---

## Related pages

- [Use it on your phone](mobile.md)
- [Give members your account keys (secrets)](secrets.md)
- [Send outside events to members automatically (webhooks)](webhook.md)
- [Settings](settings.md)
- [Troubleshooting and FAQ](troubleshooting.md)
