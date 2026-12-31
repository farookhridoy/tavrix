# Changelog

## 1.12.1 (Windows)
- **Fix: Sophos could block the Windows installer** ("Lockdown malicious behavior prevented"). The installer no longer starts hidden PowerShell or command windows, and an update no longer runs the previous uninstaller from a temporary folder. If Tavrix is open, it is asked to close normally first, so you can still save your files.
- **Updates on Windows download in your browser again.** Security software blocks apps that save and start other programs, so Tavrix no longer does that on Windows. On a Mac, updates inside the app stay as they are.
- The Windows installer no longer describes itself as an app "for macOS".

## 1.12.0
- **Updates inside the app.** **Update now** downloads the new version with a progress bar; nothing opens in the browser. Then choose **Replace and restart**, or **Keep both** (Mac) to install it beside this one with its number in the name. On Windows the normal installer opens and replaces the old version. The download must match the checksum GitHub lists for the release, or it is deleted. You are asked first if open connections or unsaved files would be closed.
- **Simpler colors.** Text, background, cursor and selected text are now dropdowns of ready-made colors, with **Theme color** to go back and **Custom…** for any other. The 16 colors used by programs are under **More colors**.
- Building Tavrix from source no longer leaves extra copies of the app that show up in Spotlight.

## 1.11.0
- **Delete selected text in the terminal.** Select part of the command you are typing, or everything with **⌘A** (**Ctrl+Shift+A** on Windows), and press **Backspace** or **Delete**: it goes in one step. Output that is already printed stays.
- **Check for Updates…** is now in the **Help** menu too.

## 1.10.0
- **Your own terminal colors.** Settings (and each session's Terminal tab) now has color pickers for text, background, cursor, selection and the 16 colors used by programs such as `ls` and `git`, with a live preview. ↺ puts one color back; choosing a theme starts from that theme's colors. The **Colors** button under the terminal opens them.
- New theme: **Midnight Green** (green text on dark navy).
- **Folder sync.** Opening a folder in the file panel changes the terminal's folder, and `cd` in the terminal moves the file panel. With split terminals the panel follows the one you are using. Turn it on or off with **⇄ Folder sync** under the terminal; it is on by default and the choice is remembered.
- Folder sync types `cd` only at an empty prompt: never into a running program or after a half-typed command. It does not change your shell's configuration; it asks the server's process list through a second channel on the same connection. It works with Linux, macOS and BSD servers. After `sudo` or `su`, or inside `tmux`, `screen` or another `ssh`, the panel cannot follow the terminal. If a server does not allow it, sync turns itself off for that tab and says so.

## 1.9.0
- **Faster paste and typing over a network.** Keystrokes and pasted text are now sent at once (`TCP_NODELAY`, as OpenSSH does). Before, the end of a paste could wait for the server to acknowledge the part before it.
- **Search the terminal scrollback**: **⌘F** on a Mac, **Ctrl+Shift+S** on Windows, or the **Find** button.
- **Saved tunnels**: tick *Start this tunnel every time this session connects* in the Tunnels window.
- **Jump hosts can ask for a password** (or a one-time code); the prompt says which server is asking.
- **Safer saving**: the editor writes a temporary file and renames it over the original, so a dropped connection does not leave a half-written file. Permissions and symlinks are kept. Where renaming is not possible or would change the file's owner, it is written in place as before. Extended attributes, ACLs and hard links are not carried over to the new file.
- Fix: non-English text in terminal output could be garbled when a character arrived split between two network packets.
- Fix: with **Copy on select** on, search matches do not replace your clipboard.

## 1.8.0
- **Windows.** Tavrix now runs on Windows 10 and later. There is a normal installer (`Tavrix-1.8.0-x64.exe`; choose the folder, Start menu entry, uninstaller), the usual Windows title bar and menu bar (File, Edit, View, Window, Help), and everything else works as on the Mac. Like the Mac build it is not signed with a paid certificate, so the first launch asks for confirmation: **More info → Run anyway** (the README, manual and website explain it step by step). The Windows build is new: it is tested and started on GitHub's Windows machines on every change, but please report anything odd.
- **Windows keys that do not fight the terminal.** `Ctrl+C` copies only when text is selected (otherwise it interrupts the running program), `Ctrl+Shift+C` always copies, `Ctrl+V` / `Ctrl+Shift+V` paste. `Ctrl+B`, `Ctrl+R`, `Ctrl+Z` and `Ctrl+C` are no longer taken by the menus, so tmux, history search and suspend work. The panel shortcuts become `Ctrl+Shift+B` (sessions), `Ctrl+Shift+E` (files) and `Ctrl+Shift+F` (full-screen editor). Every shortcut hint in the app shows the keys for your computer.
- **SFTP sessions (files only).** A new **SFTP** button next to **+**, or *Session type: SFTP* in the dialog, opens a session with the file panel and the editor but no terminal and no remote shell. It is for servers that only allow SFTP (a normal session to one of those now ends with "This service allows sftp connections only") and for when you only want to move and edit files. Passwords, keys, jump hosts and host-key checks work exactly as before. SFTP sessions carry an **SFTP** tag in the sidebar and a folder mark on the tab; the Terminal tab and startup command are hidden for them, and **Start in folder** becomes **Open this folder first**.
- The update notice offers the `.exe` on Windows and the `.dmg` on a Mac from the same release.
- The default terminal font also names Consolas and Cascadia Mono, so Windows gets a proper monospace font; the window font follows Segoe UI. The Import button in the sidebar is now an icon (⤓) to make room for SFTP.
- **Website**: a Windows download card, Windows install steps next to the Mac ones with a Mac / Windows switch, and the page picks the right one for your computer. A release without a Windows installer still builds the page, just without Windows.
- **For maintainers**: a **Windows** GitHub workflow runs the tests on Windows, builds the installer, starts the packaged app as a check, and can attach the installer to a release (`gh workflow run windows.yml -f tag=v1.8.0`). `Tavrix --smoke-test --smoke-out=FILE` starts the app hidden and writes a short health report.
- Storage wording: secrets are encrypted with the macOS Keychain on a Mac and with Windows' own protection on Windows. Data lives in `%APPDATA%\Tavrix\` on Windows.

## 1.7.0
- **Quick tour** on first launch: eight short steps that highlight the controls. Close it any time (✕, Skip, Esc); it is remembered and does not return by itself. Reopen it from **Help → Quick Tour**.
- **Manual**: a Manual button (top right, or F1) opens the full documentation inside the app, with an **Open on GitHub** button for the same pages. The in-app manual is generated from `docs/MANUAL.md` at build time, so it always matches GitHub. A **Help** menu adds Quick Tour, Manual, release notes and Report an Issue.
- **New README** with screenshots, a quick start, a feature tour, shortcuts, troubleshooting and build instructions.
- **Editor tabs**: every open file gets its own tab with its own unsaved marker, cursor, save and server-change check; Close, Reload, Save, Full screen and Make executable are now **icon buttons with tooltips**.
- **Full-screen editor** (⌘⇧F, button, or View menu; Esc leaves).
- **Show/hide panels**: icon buttons (and ⌘B / ⌘⇧B) for the sessions sidebar and the file panel.
- **Resizable layout**: drag the dividers between the sidebar, file panel, terminals and editor, and between split terminals. Double-click a divider to reset it; arrow keys nudge a focused one. Sizes are remembered.
- The session form now labels every field.
- Fixes: the editor could only grow, never shrink, when dragging its divider; closing all editor tabs at once could leave an empty editor on screen; the full-screen editor could stop short of the bottom of the window; a page-level scrollbar could appear for an instant and shift the layout. The build now fails if the renderer script has a syntax error instead of producing a blank window.
- Links in the manual open in your browser; the window and the manual can never be navigated to another site.

## 1.6.0
- **Password logins use one connection.** Before, a session with no saved password connected once just to find out it needed a password, hung up, and connected again (and every typo cost another full connection). The password is now asked for on the same connection, like OpenSSH, with up to 3 tries. This matters on servers with brute-force protection (fail2ban, firewall rate limits) that count connections or failed logins per IP. Key logins already used one connection per session.
- Servers that only accept **keyboard-interactive** (common with PAM) now work, including one-time-code prompts.
- A server that does not accept passwords at all is now explained ("it offers: publickey. Use a private key.") instead of "All configured authentication methods failed", and no password is sent to it.
- The connect timeout no longer runs while you are typing a password or answering the host-key question.
- A blank password field is no longer sent as an empty password.
- **Fix: closing the window while a session was open could throw "Uncaught Exception: Object has been destroyed"** (the connection's shutdown notified a window that was already gone). All window messages are now guarded, and closing a window ends its sessions.

## 1.5.1
- Update notice: Tavrix now also looks for a new release when you come back to its window (at most once an hour). Before, it only checked at launch and every 12 hours, so a release published while the app was already open went unnoticed.
- **Later** now stays dismissed for that version until you restart the app or choose **Check for Updates…**; a still newer release is announced as usual.
- The first window focus at launch no longer triggers a second, duplicate check.

## 1.5.0
- **Browse… button for the private key** in the session dialog: pick the key file instead of typing its path. The file window opens in `~/.ssh` with hidden files shown.
- The chosen file is checked and described right below the field: a private key, an encrypted private key (you will be asked for its passphrase), a public `.pub` file (flagged: choose the private one), or not a key. Key contents are never sent to the window.
- Fix: a key path typed as `~/.ssh/id_ed25519` now works (the `~` shorthand used to fail with "file not found").

## 1.4.2
- A visible **⚙ Settings** button in the sidebar header (next to + and Import). Settings was only reachable from the menu bar (Tavrix > Settings…, Cmd+,), which was hard to find. The menu item and shortcut still work and are now covered by a test that drives the real menu.

## 1.4.1
- Fix: the app's code signature was inconsistent (macOS reported "code has no resources but signature indicates they must be present"), a side effect of trimming languages after Electron sealed the app (since 1.2.1). On the Mac that built it the app still opened, but a downloaded copy could be shown as "damaged" instead of the usual "unidentified developer". Unsigned builds are now ad-hoc signed after packaging, so the signature verifies (`codesign --verify --deep --strict`) and macOS gives the normal prompt that right-click > Open can approve.
- Builds that use a real Developer ID are unchanged (hardened runtime stays on for notarization).
- Releases 1.2.1 to 1.4.0 have the old signature problem; use 1.4.1 or later.

## 1.4.0: settings
- **Settings window** (Tavrix menu > Settings…, Cmd+,): terminal font, size, theme (Tavrix Dark, Light, Solarized Dark, Dracula, Monokai), scrollback, cursor style and blinking, copy on select, plus connection defaults. Changes apply to open terminals immediately.
- **Session dialog is now tabbed** like MobaXterm's: Basic, Advanced, Terminal, Bookmark.
  - Advanced: jump host, keep-alive, compression, connect timeout, **start in folder** and **run command after login**.
  - Terminal: override any appearance setting for one session; blank means "use the default".
  - Bookmark: put the session in a **folder** in the sidebar (collapsible; remembered).
- Keep-alive is now on by default (every 30 s), so idle sessions are not silently dropped by routers, and a dead link is noticed after about 90 s instead of hanging.
- Startup folder/command are typed into the first terminal as you would type them, so they are visible; split panes do not repeat them. The file panel also starts in the startup folder.
- Fix: a second error from a dropped or failed connection could crash the app with a "JavaScript error in the main process" dialog. Connections now keep an error handler for their whole life.
- Saving a session now stores only known, validated fields; settings sent to the main process are clamped (font size 8-32, scrollback 0-100000, keep-alive 0-3600 s, timeout 5-120 s).
- Not covered by automated tests: the Settings menu item and its Cmd+, shortcut (the window it opens is).

## 1.3.0
- **Faster file panel over a network.** Measured on a simulated slow link: a 3,000-file folder 1.49 s -> 0.18 s at 40 ms round-trip latency and 4.2 s -> 0.5 s at 120 ms. Folder listings now keep several directory requests in flight instead of one per round trip.
- Opening a file takes about 2 round trips regardless of size (the size check and the open are sent together and the data is read in parallel pieces).
- Folders you have already visited show instantly from memory and refresh in the background; the new list replaces them only if something changed. Changes made in the app (new folder, rename, delete, upload) always show immediately.
- A slow reply for a folder you already left can no longer replace the one you are in.
- **Folders open with one click** (files: click selects, double-click edits).
- The path updates immediately when you click, and the list dims if the server is slow.
- Fix: Reload and the editor no longer read the file's size twice.

## 1.2.1
- Much smaller download: installers are now per CPU instead of one universal build. Apple Silicon **86 MB** (was 224 MB), Intel **94 MB**. Installed size drops from 521 MB to about 255 MB.
  - Separate `arm64` and `x64` disk images (the universal build carried two copies of the browser engine).
  - Only English strings are kept from Electron (about 25 MB).
  - Disk images use LZMA compression (`scripts/shrink-dmg.mjs`).
- The update notice picks the installer for your Mac's CPU.
- Not changed: memory use (Electron apps use a few hundred MB while running) and the feature set.

## 1.2.0
- Update notice: Tavrix checks this project's GitHub Releases ~10 seconds after launch and every 12 hours, and shows a bar when a newer version exists, with **Download**, **Release notes**, **Later** and **Skip this version**. It never installs anything by itself; Download opens the installer link in your browser.
- Tavrix menu: **Check for Updates…** (also reports "up to date" or errors) and **Check for Updates Automatically** (on by default; turn it off to stop all background requests).
- Only `https://github.com/farookhridoy/tavrix/...` links are ever opened, whatever the feed contains; odd version tags and look-alike hosts are ignored.
- The repository is now public (MIT).

## 1.1.0
- New file button and right-click entry: creates an empty `0644` file, opens it, and refuses to overwrite an existing one.
- Auto-save (checkbox in the editor bar, off by default, remembered): saves 1.5 s after you stop typing. If the file changed on the server it pauses and tells you rather than overwriting.
- Change detection: size and modification time (seconds) are recorded when a file is opened or saved. When the window regains focus, a clean editor reloads a changed file, a dirty editor is warned, and a deleted file is reported. Saving a changed file asks before overwriting. A Reload button takes the server version.
- "Make executable" button appears when a file starts with `#!` and has no executable bit.
- Fix: a file is no longer opened as text if it is binary, not valid UTF-8, or over 5 MB; saving such a file would have corrupted it.
- Known limits: a change within the same second that keeps the same size is not detected; the check and the write are separate calls, so a change landing between them is still possible.

## 1.0.0
- Port forwarding: local (-L), remote (-R) and dynamic SOCKS5 (-D) tunnels per connection, from the Tunnels button. Listening on anything other than loopback asks for confirmation.
- Jump hosts (ProxyJump): pick another saved session to pass through, including chains (max 5; cycles refused). Each hop's host key is verified. Jump hosts use their saved credentials. `~/.ssh/config` imports single-alias ProxyJump entries.
- Split panes: several terminals per connection, side by side or stacked; typing `exit` closes only that pane.
- Snippets: saved commands inserted into the focused terminal. Multi-line snippets are pasted (bracketed paste) so nothing runs until you press Enter, unless the snippet is set to run immediately.
- Edit saved sessions (keeps the saved secret if the field is left blank).
- Fix: uploads and downloads now keep file permissions, so an executable script stays executable (uploads used to arrive as 644).
- 18 automated tests, including tunnels, SOCKS5, jump hosts and multi-shell against a real SSH server.

## 0.5.0
- Password or key passphrase is asked for at connect time when it isn't saved, and asked again if wrong. Secrets typed there are not stored, and passwords keep leading/trailing spaces.
- Encrypted private keys are validated up front, so "needs passphrase" and "wrong passphrase" are distinct from "unreadable key".
- Transfers can be cancelled; an interrupted file is removed and the session stays usable.
- `~/.ssh/config` hosts without a `User` use your local account name (as OpenSSH does); saved sessions with an empty username do too.
- Release docs now cover notarization with a keychain profile.

## 0.4.0
- Packaging with electron-builder: universal `.dmg` (arm64 + x86_64), app icon, trimmed bundle (only the Monaco files needed at runtime).
- Signing/notarization configured via environment variables (`npm run dist:release`); see docs/RELEASING.md.
- ssh2's optional native crypto addon is excluded so the universal build works; ssh2 uses its JS fallback.

## 0.3.0
- File manager: upload/download files and folders with progress, drag and drop upload, new folder, rename, chmod, recursive delete (confirmation required; symlinks are removed, never followed; deleting `/` is refused).
- Overwrite prompts for existing destinations; symlinks are skipped in transfers.
- Right-click menu and toolbar in the file panel; double-click to open.
- Monaco editor (replaces the textarea): syntax highlighting by file extension, Cmd+S saves.
- Integration test against a real SSH server: `TAVRIX_TEST_SSH=host:port:user:keyPath npm test`.

## 0.2.0
- Host-key verification: prompt on first connect, block if the key changes (own `known_hosts.json` in the app data folder).
- Saved sessions sidebar; passwords/passphrases encrypted with macOS Keychain via Electron safeStorage.
- Import hosts from `~/.ssh/config`.
- Multiple tabs, each with its own terminal, file browser and editor.
- Editor warns before discarding unsaved changes.
- Tests for SSH config parsing and host-key verification (`npm test`).

## 0.1.0
- Initial scaffold: SSH terminal, SFTP file browser, basic remote editor.
