# Tavrix manual

Tavrix is an app for Mac and Windows that puts an **SSH terminal**, a **file manager** and a **code editor** for your servers in one window. This manual covers everything it does. Use the contents list on the left to jump around, or press <kbd>F1</kbd> in the app to open it.

![The Tavrix window: sessions on the left, terminal and files in the middle, editor tabs below](images/main-window.jpg "The main window: saved sessions, a terminal, the file panel and an editor with tabs")

## Install

1. Download the installer for your computer from the [Releases page](https://github.com/farookhridoy/tavrix/releases/latest):
   - **`…-arm64.dmg`** for a Mac with Apple Silicon (M1 and later)
   - **`…-x64.dmg`** for a Mac with an Intel processor
   - **`…-x64.exe`** for Windows 10 or later (64-bit)

   On a Mac, not sure which? Apple menu → **About This Mac** shows the chip.
2. **Mac:** open the `.dmg` and drag **Tavrix** into **Applications**. **Windows:** double-click the installer and follow it (the default folder is fine); Tavrix is added to the Start menu.
3. Open Tavrix. The first time, your computer may stop you; see below.

### The first launch warning

#### On a Mac

> **Do not skip this.** Tavrix is not signed by a paid Apple Developer account, so the first time you open a downloaded copy macOS shows **"Apple could not verify "Tavrix" is free of malware…"**. That is expected, and you only need to do this once.

1. Open Tavrix from Applications. When the warning appears, click **Done**. *Do not click Move to Trash.*
2. Open **System Settings → Privacy & Security** and scroll down to **Security**.
3. Click **Open Anyway** next to Tavrix and enter your password.
4. Open Tavrix again and click **Open**.

Prefer Terminal? This does the same thing:

```
xattr -dr com.apple.quarantine /Applications/Tavrix.app
```

#### On Windows

> **Do not skip this.** Tavrix is not signed with a paid Windows certificate, so your browser and Windows SmartScreen ask you to confirm it the first time. That is expected, and you only need to do this once.

1. If your browser says the file is not commonly downloaded, choose **Keep**, then **Keep anyway**.
2. Double-click the installer. If Windows shows **"Windows protected your PC"**, click **More info**, then **Run anyway**.
3. Finish the installer, then open Tavrix from the Start menu.

### Verify your download

Compare the SHA-256 in the release notes with your file's. The two values must match exactly:

On a Mac (Terminal):

```
shasum -a 256 ~/Downloads/Tavrix-*.dmg
```

On Windows (PowerShell):

```
Get-FileHash "$HOME\Downloads\Tavrix-*.exe" -Algorithm SHA256
```

### Updates

Tavrix tells you when a newer version is published, with a blue bar at the top. On a Mac, **Update now** downloads it, then you choose **Replace and restart** or **Keep both**, which installs the new version beside this one with its number in the name. On Windows, **Download in browser** gets the installer; open it to replace the old version. **Release notes**, **Later** and **Skip this version** are there on both. Your sessions and settings are kept. Nothing is downloaded or installed until you click. If Tavrix on a Mac cannot replace itself (for example without permission to change Applications), **Download in browser** is offered there too. Use **Help → Check for Updates…** to check right away.

## The window at a glance

| Area | What it does |
|---|---|
| **Title bar icons** (left) | Show or hide the sessions sidebar and the file panel |
| **Manual** (right) | Opens this manual |
| **Sessions sidebar** | Your saved servers, in folders. **+** adds one, **Import** reads `~/.ssh/config`, **⚙** opens Settings |
| **Snippets** | Saved commands you can insert with one click |
| **Tabs** | One tab per connection |
| **File panel** | The server's files for the connected tab |
| **Terminals** | One or more shells on the server |
| **Editor** | Opens below the terminals when you open a file, with a tab per file |
| **Status bar** | Messages, transfer progress, and the Folder sync, Colors, Find, Split, Close pane and Tunnels buttons |

Every thin divider between panels can be dragged to resize it. Double-click a divider to reset it.

## Connect to a server

Click **+** in the sidebar (or **SFTP** for a files-only session, see below). The dialog has four tabs, like the session settings in other SSH tools; the **Session type** at the top of the first tab chooses between SSH and SFTP.

### Basic

![The Basic tab: host, port, username, password and a private key with a Browse button](images/session-basic.png "Basic: where to connect and how to log in")

- **Host**, **Port** (22 by default) and **Username**.
- **Password**, or a **private key**. Click **Browse…** to pick the key file: the file window opens in your `~/.ssh` folder with hidden files shown. Typing `~/.ssh/id_ed25519` works too.
- Under the key field Tavrix says what you picked: a private key, an **encrypted** private key (you will be asked for its passphrase when you connect), a **public** key (`.pub`, which will not work; choose the matching private file), or not a key at all.

![Choosing a private key: Tavrix confirms what kind of key it is](images/key-browse.png "After picking a key, Tavrix tells you what it is")

**Save this session** (on the Bookmark tab) stores the session. Passwords and passphrases are encrypted with your system's secure storage (the macOS Keychain, or Windows' own protection); they are never written as plain text. If you do not save a password, Tavrix asks for it while connecting. Wrong passwords are retried on the same connection, up to three times.

### Advanced

![The Advanced tab: jump host, keep-alive, compression, timeout, start folder and a command](images/session-advanced.png "Advanced: the connection options")

- **Jump host**: connect through another saved session first (a bastion). Chains work; each hop's host key is checked. Jump hosts use their saved credentials.
- **Keep-alive**: sends a tiny message every 30 seconds by default so routers and firewalls do not drop an idle session. `0` turns it off. A dead connection is noticed after about three missed messages.
- **Compression** and **Connect timeout** (20 seconds by default). Time you spend typing a password or answering the host-key question does not count toward the timeout.
- **Start in folder**: after login, Tavrix types `cd` to this folder in the first terminal, and the file panel opens there.
- **Run command after login**: typed into the first terminal. Both are typed where you can see them; nothing is hidden. Split terminals do not repeat them.

### SFTP sessions (files only)

Some servers only allow file transfer, with no shell. Others you simply want to browse and edit without a terminal. For these, click **SFTP** in the sidebar (or set **Session type** to *SFTP* in the New connection dialog).

- The connection is made exactly like an SSH session, with the same host, port, user, password or key, jump host and host-key check.
- Tavrix never opens a remote shell. The tab shows the **file panel and the editor** only: browse, open and edit files, upload and download, rename, change permissions, create files and folders.
- The Split, Close pane and Tunnels buttons are not shown, because there is no terminal.
- In the sidebar the session carries an **SFTP** tag, and its tab a small folder mark. **Start in folder** becomes **Open this folder first**; the startup command and the Terminal tab do not apply and are hidden.
- To turn an SFTP session into a normal SSH one (or back), edit it and change **Session type**.

If an ordinary SSH session to a server that allows only SFTP shows *"This service allows sftp connections only"* in the terminal, make it an SFTP session instead.

## Terminal

![The Terminal tab: font, size, theme, scrollback, cursor and copy-on-select, each set to Default](images/session-terminal.png "Terminal: look of this one session")

Override the look of the terminal for this session only. Anything left on **Default** follows the global setting (see [Settings](#settings)). Handy for giving production servers a red-ish theme.

### Bookmark

![The Bookmark tab: a sidebar folder and the Save this session option](images/session-bookmark.png "Bookmark: put the session in a sidebar folder")

Choose a **folder** for the session. Folders appear in the sidebar and can be collapsed; Tavrix remembers which are open.

### Host keys: is this really my server?

The first time you connect to a server, Tavrix shows its **fingerprint** and asks whether to trust it. If a trusted server later presents a *different* key, Tavrix blocks the connection with a warning, because that can mean someone is intercepting the connection. If the server was legitimately reinstalled, remove its line from `known_hosts.json` in the app data folder (see [Where Tavrix keeps things](#where-tavrix-keeps-things)).

### Importing from `~/.ssh/config`

Click **Import** in the sidebar. Tavrix adds each concrete `Host` it finds (wildcards are skipped) with its `HostName`, `User`, `Port` and `IdentityFile`. A host without a `User` uses your account name on this computer, as OpenSSH does. A `ProxyJump` that names a single other host is linked as a jump host; longer chains are reported and left for you to set.

### Servers with one-time codes, or without passwords

Some servers ask for a **one-time code** after the password, or accept passwords only through "keyboard-interactive" login. Tavrix handles both and asks you for each answer. If a server accepts only keys, Tavrix says so ("it offers: publickey. Use a private key.") instead of trying passwords.

## Terminal

The terminal behaves like your system's own: on a Mac <kbd>⌘C</kbd> copies and <kbd>⌘V</kbd> pastes; on Windows <kbd>Ctrl+C</kbd> copies when text is selected (otherwise it interrupts the running program), <kbd>Ctrl+Shift+C</kbd> always copies, and <kbd>Ctrl+V</kbd> or <kbd>Ctrl+Shift+V</kbd> pastes. To search the scrollback, press <kbd>⌘F</kbd> (<kbd>Ctrl+Shift+S</kbd> on Windows) or click **Find**; <kbd>Enter</kbd> goes to older matches, <kbd>Shift+Enter</kbd> to newer ones, <kbd>Esc</kbd> closes. Turn on **Copy on select** in Settings to copy as soon as you select text. To delete part of the command you are typing, select it and press <kbd>Backspace</kbd>; to clear all of it, press <kbd>⌘A</kbd> (<kbd>Ctrl+Shift+A</kbd> on Windows) first. Output that is already printed is not removed. Typing `exit` in the last terminal ends the connection.

### Folder sync

With **⇄ Folder sync: on** (the button under the terminal), the terminal and the file panel stay in the same folder:

- Open a folder in the file panel and Tavrix types the matching `cd` in the terminal.
- `cd` in the terminal, and the file panel follows. With several terminals it follows the one you last clicked.

Tavrix types only at an empty prompt. If a program is running, or you have a half-typed command, the terminal is left alone and the status bar says so. Click the button to turn sync off; new tabs start with your last choice.

It works with Linux, macOS and BSD servers and changes nothing in your shell's configuration. After `sudo` or `su` the server does not let Tavrix see the folder, and inside `tmux`, `screen` or another `ssh` it sees only that program, so the panel stays where it was. If a server does not allow it at all, sync turns off for that tab.

### Colors

Click **Colors** under the terminal to choose your own colors; see [Settings](#settings).

### Split terminals

![Three terminals on one connection, side by side, with dividers you can drag](images/split-panes.jpg "Several terminals share one connection and can be resized")

- **Split →** puts a new terminal beside the current ones; **Split ↓** stacks them. A tab uses one direction at a time.
- **Close pane** closes the focused terminal.
- Every terminal shares **one** network connection, so splitting does not open more connections to your server.
- **Drag a divider** to resize; **double-click** it to make the terminals equal again. The arrow keys move a focused divider by 20 pixels (hold <kbd>Shift</kbd> for 100).

## Files

The panel on the left of a connected tab shows the server's files.

- **Click a folder** to open it; the terminal goes there too while [Folder sync](#folder-sync) is on. **Double-click a file** to edit it.
- **Right-click** a file or folder for **Download…**, **Rename…**, **Permissions…** (octal, like `644` or `755`) and **Delete**. Deleting a folder asks first and removes everything inside it.
- **Right-click the empty area**, or use the buttons at the top: **↑** parent folder, **⟳** refresh, **+ File**, **+ Folder**, **Upload**.
- **Upload** by clicking *Upload*, or by **dragging files and folders from Finder (or File Explorer)** onto the panel. If a name already exists you are asked whether to replace it.
- **Download** a file or a whole folder; you choose where it goes. A progress bar shows the transfer with a **Cancel** button. Cancelling removes the half-copied file.
- File permissions are kept in both directions, so an executable script stays executable. Symbolic links are skipped in transfers.
- Folders you have visited show instantly and refresh quietly behind; a big folder is read with several requests at once, which makes a big difference on a distant server.

## Editor

Open a file and the editor appears below the terminals.

![Several files open in editor tabs, with syntax highlighting and an unsaved marker](images/editor-tabs.jpg "Each open file gets its own tab; the dot marks unsaved changes")

- **Tabs**: every file opens in its own tab. Click to switch, **×** (or middle-click) to close. A dot ● marks unsaved changes; closing a file with unsaved changes asks first. Cursor position and scroll are remembered per file.
- **Syntax highlighting** by file extension.
- **Save** with <kbd>⌘S</kbd> (<kbd>Ctrl+S</kbd> on Windows) or the **Save** button. **Auto-save** (checkbox in the editor bar) saves 1.5 seconds after you stop typing; it is off by default.
- **Changes on the server are noticed.** Tavrix remembers each file's size and time when you open or save it. When you come back to the window, a file you have not edited reloads itself if it changed on the server; a file with your unsaved edits is only flagged. Saving over a changed file asks before overwriting, and auto-save pauses instead of overwriting. **Reload** takes the server's version.
- **Make executable** appears for a file that starts with `#!` but is not executable.
- Binary files, files that are not valid UTF-8 text, and files over 5 MB are not opened as text, because saving them would damage them. Download them instead.
- **New files** are created empty with permissions `644`.

### Full-screen editor

![The editor using the whole window](images/fullscreen-editor.jpg "Full-screen editor: everything else steps aside")

Click **⤢ Full screen** in the editor bar, choose **View → Full Screen Editor**, or press <kbd>⌘⇧F</kbd> (<kbd>Ctrl+Shift+F</kbd> on Windows). The sidebar, file panel and terminals step aside. Press <kbd>Esc</kbd> (or click **⤡ Exit full screen**) to bring them back. This is separate from the macOS full-screen window button.

### Making room

Drag the divider between the terminals and the editor up or down. Tavrix remembers the proportion for new tabs.

## Tunnels (port forwarding)

Click **Tunnels** in the status bar of a connected tab.

![The Tunnels window with one running tunnel and the form to add another](images/tunnels.png "Tunnels: forward ports through the server")

| Type | What it does | Example |
|---|---|---|
| **Local (-L)** | Opens a port on your computer that leads to a host reachable *from the server* | Reach a database that only the server can see: listen on `5433`, destination `db.internal:5432`, then point your app at `localhost:5433` |
| **Remote (-R)** | Opens a port on the *server* that leads back to a service on your computer | Show a dev site running on your computer at `localhost:3000` to someone on the server |
| **Dynamic (-D)** | A SOCKS5 proxy on your computer that sends traffic out through the server | Set `localhost:1080` as the SOCKS proxy in a browser to browse from the server's network |

Listening addresses default to `127.0.0.1` (only your computer). Listening on anything else asks for confirmation, because anyone who can reach your computer could then use the tunnel. Use **Stop** to close a tunnel; tunnels also end with the connection.

For a saved session, tick **Start this tunnel every time this session connects** before starting it. Saved tunnels are listed in the same window, where **Remove** forgets one. If one cannot start (for example the port is busy), the session still connects and the bar at the bottom says why.

## Snippets

![The snippet editor: a name, the text to insert, and an option to press Enter for you](images/snippets.png "Snippets: commands you type often (they are listed in the sidebar)")

Click **+** next to **Snippets** to save a command. Click a snippet to insert it into the terminal that has focus. A snippet is **typed but not run** unless you tick *Press Enter after inserting*, and a multi-line snippet is pasted as one block, so nothing executes until you press <kbd>Enter</kbd>.

## Settings

Open Settings with the **⚙** button in the sidebar, or <kbd>⌘,</kbd> (<kbd>Ctrl+,</kbd> on Windows).

![The Settings window](images/settings.png "Settings: how every terminal looks, and connection defaults")

| Setting | Notes |
|---|---|
| **Font**, **Font size** | Any installed monospace font; 8 to 32 |
| **Theme** | Tavrix Dark, Light, Solarized Dark, Dracula, Monokai, Midnight Green |
| **Text color**, **Background**, **Cursor color**, **Selected text** | Pick a color from the list, **Theme color** to go back, or **Custom…** for any color. **More colors** has the 16 colors programs use. Choosing a theme clears them all |
| **Scrollback lines** | 0 to 100,000 |
| **Cursor**, **Cursor blinks** | Block, bar or underline |
| **Copy on select** | Copies selected text automatically |
| **Keep-alive**, **Compression**, **Connect timeout** | Defaults for all sessions; a session can override them on its Advanced tab |

Changes apply to open terminals immediately. **Reset to defaults** fills the form with the original values; nothing changes until you press **Save**.

## Keyboard and mouse

| Action | Mac | Windows |
|---|---|---|
| Settings | <kbd>⌘,</kbd> | <kbd>Ctrl+,</kbd> |
| Show or hide the sessions sidebar | <kbd>⌘B</kbd> | <kbd>Ctrl+Shift+B</kbd> |
| Show or hide the file panel | <kbd>⌘⇧B</kbd> | <kbd>Ctrl+Shift+E</kbd> |
| Full-screen editor on or off | <kbd>⌘⇧F</kbd> | <kbd>Ctrl+Shift+F</kbd> |
| Search the terminal | <kbd>⌘F</kbd> | <kbd>Ctrl+Shift+S</kbd> |
| Save the open file | <kbd>⌘S</kbd> | <kbd>Ctrl+S</kbd> |
| Select everything in the terminal | <kbd>⌘A</kbd> | <kbd>Ctrl+Shift+A</kbd> |
| Delete the selected part of your command | <kbd>Backspace</kbd> | <kbd>Backspace</kbd> |
| Copy in the terminal | <kbd>⌘C</kbd> | <kbd>Ctrl+Shift+C</kbd>, or <kbd>Ctrl+C</kbd> when text is selected |
| Paste in the terminal | <kbd>⌘V</kbd> | <kbd>Ctrl+V</kbd> or <kbd>Ctrl+Shift+V</kbd> |
| Open this manual | <kbd>F1</kbd> | <kbd>F1</kbd> |
| Leave full-screen editor, close the tour | <kbd>Esc</kbd> | <kbd>Esc</kbd> |
| Resize a divider with the keyboard | focus it, then <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> (<kbd>Shift</kbd> for bigger steps) | same |
| Reset a divider | double-click it | same |
| Close a file tab | click **×**, or middle-click the tab | same |

On Windows, plain <kbd>Ctrl+C</kbd>, <kbd>Ctrl+Z</kbd>, <kbd>Ctrl+R</kbd> and <kbd>Ctrl+B</kbd> are left for the program in the terminal (interrupt, suspend, history search, the tmux prefix), so the panel shortcuts use <kbd>Ctrl+Shift</kbd>.

## The quick tour

The first time you open Tavrix, a short tour points out the main controls.

![A step of the quick tour, with the highlighted control and a short explanation](images/tour.png "The quick tour highlights each control in turn")

Close it any time with **✕**, **Skip tour** or <kbd>Esc</kbd>; it will not come back by itself. Bring it back from **Help → Quick Tour** or the **Quick tour** button in this manual.

## Where Tavrix keeps things

Everything lives in `~/Library/Application Support/Tavrix/` on a Mac and in `%APPDATA%\Tavrix\` on Windows:

| File | Contents |
|---|---|
| `sessions.json` | Saved sessions. Passwords and passphrases are stored encrypted with the macOS Keychain or Windows' own protection, never as plain text |
| `known_hosts.json` | Server fingerprints you trusted |
| `settings.json` | Your settings and whether you have seen the tour |
| `snippets.json` | Your snippets |

To start fresh, quit Tavrix and delete that folder. Deleting the app itself leaves it behind.

## Privacy

Tavrix has no accounts, analytics or telemetry. Its **only** automatic network request is the update check: an anonymous request to `api.github.com` for this project's latest release, at launch, every 12 hours, and when you return to the window after an hour. GitHub sees your IP address, and the request carries the Tavrix version. Turn it off with **Tavrix menu → Check for Updates Automatically**. Everything else goes only to the servers you connect to.

## Troubleshooting

**Windows says "Windows protected your PC".** Click **More info**, then **Run anyway**. See [The first launch warning](#the-first-launch-warning).

**macOS says Tavrix "Not Opened" or "damaged".** See [The first launch warning](#the-first-launch-warning). Click **Done**, then **Open Anyway** in System Settings → Privacy & Security.

**"Authentication failed".** Check the username and password. If the server accepts only keys, pick your private key with **Browse…**. If you chose a `.pub` file, choose the private file next to it.

**"Host key has CHANGED".** The server presented a different key than the one you trusted. If you did not reinstall or move the server, do not connect. If you did, remove its entry from `known_hosts.json`.

**The connection drops when idle.** Keep-alive is on at 30 seconds by default. Lower it on the session's Advanced tab if a network is more aggressive, or check that the server answers keep-alives.

**The server blocks my IP address a few minutes after I connect.** That is a security rule on the server or its provider (for example *fail2ban*, a firewall rate limit, or a cloud "security group"); a web terminal from the provider's own site works because it runs inside their network. Tavrix uses a single connection per session (terminals, file panel and editor all share it), and asks for a password on that same connection, so it makes fewer connections than most tools. To find the cause:
1. Compare with your system's own SSH: run `ssh -v user@host` in Terminal (or PowerShell). If it is blocked too, the rule is not about Tavrix.
2. On the server, check what banned you: `sudo fail2ban-client status sshd` and `sudo tail /var/log/auth.log`. Unban with `sudo fail2ban-client set sshd unbanip YOUR.IP`.
3. Prefer a **key** over a password, and avoid several wrong password attempts in a row.
4. Ask your provider whether connections are limited per IP.

**The file panel is slow.** Each folder needs a couple of round trips to the server, so very distant servers feel slower. Folders you have already visited open instantly.

**A file will not open in the editor.** It is binary, not UTF-8 text, or over 5 MB. Download it instead.

**Start over.** Quit Tavrix and delete `~/Library/Application Support/Tavrix` (Mac) or `%APPDATA%\Tavrix` (Windows).

## Getting help

- [Report a problem or suggest something](https://github.com/farookhridoy/tavrix/issues)
- [Release notes](https://github.com/farookhridoy/tavrix/releases)
- The project page and source: [github.com/farookhridoy/tavrix](https://github.com/farookhridoy/tavrix)
