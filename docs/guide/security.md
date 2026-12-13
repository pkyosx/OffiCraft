# Protect your studio

After reading this page, you can control who gets into the console, prepare before opening access from your phone or from outside, and know which keys and files you need to keep safe.

Behind the console is your entire studio: members have wide permissions on your computer, and the Secret tab holds the account keys you have handed to members. So set up how you sign in to the console first, and only then think about connecting from outside.

---

## Before opening access from outside

By default, the console can only be opened on the computer OffiCraft is installed on; phones and other computers cannot connect directly. To use it from a phone or another computer, tell Mira "I want to reach the console from somewhere other than this computer". See [Use it on your phone](mobile.md).

**Before forwarding is turned on, do these three things first:**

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

You only need to be careful when you copy a database backup to another computer (for example, when you change computers): backups do not include `vault.key`, so take `vault.key` along with them. Otherwise the existing secrets cannot be read and can only be deleted and created again. Leaving `vault.key` out of backups is deliberate: someone who gets hold of only a backup cannot decrypt the secrets inside it. Take `channel-identity.key` from the same folder along too: it is the server's identity for the encrypted channel, backups do not include it either, and once machines have joined the encrypted channel, a server without it keeps the channel off for every machine, including ones that have not joined yet, until the file is back in that folder and the server has been restarted (the server reads it only when it starts).

For the steps to back up and restore the database, see "Backup and restore" in [Troubleshooting and FAQ](troubleshooting.md). For adding, editing, and deleting secrets, and how members fetch them, see [Give members your account keys (secrets)](secrets.md).

---

## Signing keys

Signing keys are what OffiCraft uses to prove that sign-ins and share links are valid. Your sign-in, the sign-ins of members and machines, and the links copied from the share icon on files and comparisons are all checked against a signing key.

If you suspect a sign-in or a share link has leaked:

1. Turn on "Developer mode" in **Settings › Advanced settings**, go to the "Signing keys" card in **Settings › Security settings** and press "Create a new key". The new key takes over immediately, and nobody who is signed in is signed out.
2. Wait until every machine has come online at least once, so that it switches to the new key.
3. Press "Remove" next to the old key.

**Removing cannot be undone and takes effect immediately**: every sign-in and share link signed with the old key stops working, and people holding those links are not notified. Machines that have not yet switched to the new key are disconnected immediately. So before removing, make sure every machine has come online.

**After enforce mode has been turned on** (see "Encrypted channel" below), these steps reach only what was signed since then. Turning enforce mode on takes every older key off the card: sign-ins signed with them stop working at once, but share links made with them keep working, and those keys can no longer be seen or removed anywhere. A share link made before enforce mode was turned on therefore cannot be stopped from the console.

For a description of the Signing keys card, see "Security settings" in [Settings](settings.md). For how long your browser login, member logins and machine logins stay active, see the same "Security settings" section.

## Encrypted channel

Besides the HTTPS of your forwarding, machines and browsers can talk to the server through an encrypted channel that ends inside the server itself: a relay in between (a tunnel, a CDN) carries only encrypted bytes and cannot read or change requests, even if it can read HTTPS traffic. The server's side of the channel is `channel-identity.key` (see "Secrets and vault.key" above for why to take it along when you move the server).

**Joining.** Nothing needs to be turned on:

- A machine joins by itself the first time its upgraded warden starts. From then on all of its traffic, and that of members started on it afterwards, goes through the channel. When the channel cannot open, or the machine's channel files are damaged or cannot be read, nothing falls back to a direct connection: the machine shows as offline and keeps trying. One case is different: if the warden cannot open its local entry (the loopback address its members connect through), for example because `channel-local.secret` is damaged, the warden itself stays on the channel, but members started on that machine while this lasts use the direct connection, outside the channel, and while enforce mode is on the server refuses them. The warden log then says "local entry failed"; see [Troubleshooting](troubleshooting.md). Members started before the machine joined keep their direct connection until they restart.
- A browser joins by itself after you sign in. It keeps a key that cannot be copied out of the browser; from then on the console loads only through the channel, and if the channel cannot open, the page says so instead of loading unencrypted.

**Account security › Encrypted channel** (in your profile menu) shows how many machines and browsers have joined, lists each joined machine and browser with when it was last used, and lets you remove any of them. A removed browser cannot join again with the same key. The next time it opens the console, the page says its key was removed; press "Join again" there and sign in as usual, which makes it join with a new key (while enforce mode is on, it joins with the password and an approval, as described below). A removed machine comes back on the channel only when you run a new install command on it, or, for the server's own machine, when you press "Install" on its row in Monitor › Machines; the assistant cannot bring it back for you (until then its warden stays offline, or uses the direct connection after a restart while enforce mode is off).

**Yellow and red marks.** A yellow exclamation mark on a member or a machine means it is still on the old direct connection. A member moves to the channel the next time it restarts, for example after a Refocus. A red mark on a machine means two different keys tried to register for it, or a key was presented for it after you removed its key; reinstall it with the install command from Monitor.

**Enforce mode.** "Turn on enforce mode…" makes the server accept only the encrypted channel. The confirmation lists who would be cut off. Turning it on makes every earlier sign-in credential stop working at once (joined machines and their members get new ones through the channel by themselves), and closes the live event connections of anything still on a direct connection; share links keep working. Members cut off this way cannot reach the server until they restart, so the server sends your assistant a message naming them and asking it to start them again; a member on a machine that has not joined comes back only after that machine is reinstalled. Turning it on again, from the button or the command below, does the same once more: every credential issued since the last time stops working too. It can be turned on from a browser that has joined, or on the server host; it can only be turned off on the server host:

```bash
ocserverd channel-enforce on
ocserverd channel-enforce off
```

Run them with the same configuration the server runs with (for a second studio, the same `OC_CONFIG`); the running server follows within seconds. Turning it on from the server host signs out every browser too, including the ones that have joined; they sign in again through the channel. Turning it off lets direct, unencrypted connections in again; credentials that stopped working when it was turned on stay invalid.

**A new browser while enforce mode is on** joins with your password: the page asks for the password (and the two-factor code, if you use one). The password is not sent; it only lets the server and the new browser confirm each other. The new browser then waits for approval: on a browser that has already joined, open Account security › Encrypted channel, check that the confirmation code there matches the one on the new browser, and press "Approve". A request nobody approves is removed after 15 minutes. Password joining becomes available once you have signed in with the password at least once after upgrading. It uses a second key file, `channel-opaque.key`, in the same folder as the database; take it along with the others when you move the server.

To keep a single machine on the direct connection (for example while diagnosing), start its warden with `OC_CHANNEL=off`; this does not work while enforce mode is on.

---

## Related pages

- [Use it on your phone](mobile.md)
- [Give members your account keys (secrets)](secrets.md)
- [Send outside events to members automatically (webhooks)](webhook.md)
- [Settings](settings.md)
- [Troubleshooting and FAQ](troubleshooting.md)
