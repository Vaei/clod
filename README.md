# Clod

A Windows app that runs your Claude Code sessions side by side. It adds **Open with Clod** to Explorer's right-click menu, shows which sessions need you, queues prompts between sessions, and keeps Unreal builds from colliding.

<img width="1400" height="880" alt="Clod_2026-11-28_09-43-21" src="https://github.com/user-attachments/assets/7fb74c0c-5b40-498e-b12a-c0543fc4f0ef" />

- **Open with Clod** on any folder in Explorer starts a Claude session there.
- A sidebar of sessions grouped by project, reopened with their state on the next launch.
- Each session shows whether it's working, needs your answer, or finished, with sounds and a window flash when it needs you.
- Queue a prompt to run when another session finishes.
- Unattended mode lets Claude decide instead of asking, and lists its decisions afterwards.
- A per-project overseer that reports on and prompts that project's sessions.
- A notes pane where sessions put text for you to copy elsewhere.
- Unreal builds and perf runs wait for each other instead of colliding, and hung Unreal processes are closed.
- Copy without Claude's line wrapping, paste images and files, click file paths to open them.

## Get it working

You need Windows, [Git for Windows](https://git-scm.com/download/win) installed at `C:\Program Files\Git`, Node.js, and `claude` working in Git Bash.

1. Install and build:

   ```bash
   npm install
   npm run package
   ```

2. Add the Explorer menu entry and the Start menu shortcut:

   ```bash
   npm run menu:install
   ```

3. Right-click a folder, or the empty space inside one, and choose **Open with Clod**.
4. On first launch, choose how Claude handles permissions. A Claude session starts in that folder and appears in the sidebar.

## Troubleshooting

**Open with Clod isn't in the menu.** On the Windows 11 compact menu it's under **Show more options** (Shift+F10).

**The menu shows the old icon.** Explorer caches icons. Sign out and back in.

**`npm run package` fails because a file is in use.** Clod is running. Close it and run the command again.

**A session stays on Starting.** Claude reports its state through hooks that call `curl` in Git Bash. Check that the terminal shows Claude's prompt. If it shows `claude: command not found`, add Claude to your Git Bash `PATH`. A folder Claude doesn't trust yet stops at the trust prompt until you answer it.

**Ctrl+V pastes nothing.** The clipboard holds something other than text, an image or copied files.

**A session says "Waiting: Unreal Editor for X is open".** Its build waits until another project's editor closes. Sessions in the editor's own project aren't held. To stop waiting, turn off **Builds wait while another project's Unreal Editor is open** in **Preferences > Unreal**.

**Typing lags while a build runs.** Turn on **Keep typing responsive under load** in **Preferences > Display**. It runs Claude and Clod above normal priority; it applies to sessions started after you turn it on, and to Clod at once. Claude still draws each keystroke itself, so extreme load can still slow it.

**Quitting warns that sessions are working.** Quitting stops them mid-task. They reopen next launch, but the interrupted task doesn't continue on its own.

## Use it

| To | Do |
| --- | --- |
| Start a session in a project | Click **+** on the project header, or press Ctrl+T |
| Add a project | **Add project** at the bottom of the sidebar |
| Switch session | Click it, or press Ctrl+PgUp / Ctrl+PgDn |
| Close a session | **×** on the row, middle-click the row, or Ctrl+W |
| Close a project | **×** on its header. A project stays in the sidebar after its last session closes |
| Get a closed session back | `/resume` or `claude --continue` in that folder |
| Rename a session | Double-click its name, or press F2 |
| Copy a session's ID | Right-click the session |
| Reorder | Drag sessions within a project, or drag project headers |
| Copy | Select text; it's copied as you select, with Claude's line wrapping undone. Ctrl+C also copies a selection, and without one interrupts Claude. Ctrl+Shift+C copies exactly as shown |
| Terminal menu | Right-click in the terminal: copy, paste, select all, clear typed text, copy session name, rename, queue, unattended, close |
| Paste | Ctrl+V or Shift+Insert. Images go to Claude as Alt+V; copied files paste as paths |
| Delete selected prompt text | Select it with the mouse, then Delete or Backspace |
| Clear what you've typed | Ctrl+Shift+Backspace |
| New line in Claude's prompt | Shift+Enter. After a `1.`, `-`, `*` or `•` item it starts the next item; on an empty item it ends the list |
| Jump between the prompts you sent | Alt+PgUp and Alt+PgDn. The prompt whose reply you're reading stays pinned at the top; click it to scroll back to it |
| Find text in a session | Ctrl+F. Enter steps to older matches, Shift+Enter to newer ones, Esc closes. Clod runs Claude without its fullscreen view so the whole session stays searchable. The Preferences setting **Keep all output in the terminal's scrollback** turns that off |
| Keep text to copy, or prompts for later | **Notes** in the title bar, or Ctrl+Shift+N. **Shared** tabs are seen by every session and kept until you delete them; the others belong to the session. Sessions put text you'll paste elsewhere here with `write_note` |
| Run a prompt after another session finishes | **Queue prompt** in the title bar, pick the session to wait for, Ctrl+Enter |
| Let Claude decide instead of asking | **Unattended** in the title bar. Its decisions are listed when you turn it off or it finishes |
| Direct a project's sessions from one place | The eye on the project header opens its overseer. Ask it what each session in that project is doing, or to send or queue prompts |
| Change sounds, permissions, the feedback survey and Unreal rules | The gear at the bottom of the sidebar |

Sessions still open when you quit Clod reopen on the next launch, with the state they had. One that was working shows **Interrupted by restart**.

| State | Shown as |
| --- | --- |
| Working | Spinning ring, with elapsed time and output tokens |
| Needs your answer, or errored | Throbbing amber dot, bold title. Repeats its sound and flashes the window until you look at it |
| Finished | Still teal dot until you have looked at it and moved on. Sounds once |
| Waiting on background work | Slow grey spinner, "Waiting on 1 shell". Claude ended its turn with a shell or agent still running and carries on when it finishes |
| Queued | Two bars |
| Idle | Hollow ring |
| Claude exited | Dash |

When two sessions start an Unreal build, the second waits until the first ends, and its row says why. Perf-sensitive runs (Insights traces, game, PIE and benchmark runs) also wait for builds and for each other. Sessions can hold the perf lock across several commands with the `claim_perf_lock` tool. Every session can list Unreal processes with `unreal_processes` and close one that is hung, its own, or unowned in its project with `stop_unreal_process`, so a stuck editor doesn't leave sessions waiting on you. Clod also closes Unreal processes that stay not responding for 5 minutes, or `-Cmd` runs with no CPU activity for 20 minutes.

## Options

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs Clod from source with hot reload |
| `npm run package` | Builds `dist\win-unpacked\Clod.exe` |
| `update.cmd` | With Clod closed: installs the newest build (a staged `dist-next`, or builds one), re-registers the menu and starts Clod |
| `npm run menu:install` | Adds **Open with Clod** for folders, folder backgrounds and drives, and a Start menu shortcut |
| `npm run menu:uninstall` | Removes it |
| `npm run icon` | Regenerates `build\icon.ico` (needs Python with Pillow) |

Clod keeps its state in `%APPDATA%\Clod`: `prefs.json`, `open.json` (sessions to reopen), `names.json` (your session names), `notes.json` (notes pane tabs) and `claude-hooks.json` (the hooks passed to Claude with `--settings`). Set `CLOD_USER_DATA` to a folder to run a second copy with its own state.

## Changelog

Versions are `major.minor.hotfix` and tagged `vMAJOR.MINOR.HOTFIX`, for example `v0.1.0`. To build one, run `git checkout v0.1.0` before `npm install`. Preferences shows the version you're running.

### 0.12.0 (2026-12-12)

- A queued prompt waits until the session it follows has no background shells or agents left running, not just until its turn ends.

### 0.11.0 (2026-12-10)

- Right-clicking a file link in a session offers to open it, open its folder or copy its path.

### 0.10.0 (2026-12-07)

- Star a session from its row or the terminal menu to mark it as a favourite. A starred session can't be closed until you unstar it, and the Preferences setting **Keep starred sessions open until you unstar them** turns that off.
- A pencil on a session's row shows it has a prompt you typed but haven't sent.
- Ctrl+F finds text in a session.
- Right-clicking a session copies the name other sessions message it by, instead of its ID.
- Folder links in the terminal open in your default file manager instead of always in Explorer.

### 0.9.0 (2026-12-07)

- Ctrl+Shift+T reopens the last session you closed, with its conversation and any unsent prompt.
- Sessions an overseer starts appear under it in the sidebar, including after a restart, and opening one no longer switches you away from what you're doing.
- Click a `file:///` link in the terminal to open the file.
- A partial path Claude prints opens the file it edited or read with that name, and paths also resolve against the folder Claude is working in.
- Mouse clicks no longer type stray characters at the shell prompt after a program exits without cleaning up.

### 0.8.2 (2026-12-04)

- Shift+Enter in the middle of a numbered list renumbers the items below the new one.

### 0.8.1 (2026-12-04)

- A session with a shell, monitor or other background work still running no longer shows Idle after a long reply.

### 0.8.0 (2026-12-02)

- Press the mouse back and forward buttons to switch between the sessions you visited before.
- Ctrl+Z undoes the last edit to Claude's prompt.
- Unsent text in Claude's prompt comes back after you restart Clod, including in a new session you hadn't sent anything to yet.
- The session status shows monitors, MCP tasks and other background work that is still running, as well as shells and agents.
- Clod closes without hanging when sessions are open.

### 0.7.0 (2026-12-01)

- Click a file path in the terminal to open it, without holding Ctrl.
- Clicking a web link in the terminal asks before opening it in your browser. Tick **Don't ask again**, or turn off **Ask before opening web links** in Preferences, to skip the question.
- Shift+Enter on an empty list item ends the list reliably, including when you press it quickly.
- The version shown in Preferences, and the check for newer ones, follow your checkout while `src` hasn't changed since you built.

### 0.6.0 (2026-11-30)

- Middle-click a session in the sidebar to close it.
- Closing a session that is still working asks first.
- **Move typed prompt here** in the Queue prompt box takes the prompt typed in the terminal and clears it there.
- Queued prompts and ones sent from other sessions submit when they end in a backslash.

### 0.5.0 (2026-11-29)

- Ctrl+click a file path in the terminal to open it in its default app. Executables and scripts are shown in Explorer instead.
- Confirmations appear in Clod's own dialog instead of native message boxes.

### 0.4.0 (2026-11-29)

- Sessions reopened at launch come back again if Clod is closed before they finish starting.
- A prompt removed from the queue stays in the Queue prompt box, across restarts, until you send or discard it. A queued prompt that was waiting at quit comes back the same way.
- A prompt queued after a new session waits for that session's first turn.
- Middle-click a notes tab to delete it.
- Sessions stay silent on messages from other sessions that need nothing from them.

### 0.3.0 (2026-11-28)

- A notes pane beside the terminal holds shared and per-session tabs, with Copy all and Paste into prompt. Sessions write text for you to copy there.
- Alt+PgUp and Alt+PgDn jump between the prompts you sent, and the prompt you're reading the reply to stays pinned at the top.
- `update.cmd` rebuilds a staged update that is older than the source.
- Deleting a prompt selection, and clearing a prompt with trailing spaces, remove the right text.

### 0.2.0 (2026-11-28)

- The sidebar says when a newer version is tagged on GitHub.
- Claude and Clod run above normal priority, so typing keeps up while builds load the CPU.
- Shift+Enter continues numbered and bulleted lists.
- Sessions that ended a turn with a shell or agent still running show "Waiting on" instead of idle.
- Sessions can see who owns each Unreal process and close hung ones; Clod closes hung ones itself.
- Reopened sessions keep their state (finished, needs your answer), and ones cut off mid-task show "Interrupted by restart".
- Delete or Backspace removes selected prompt text, and Ctrl+Shift+Backspace clears the prompt.
- Copied text has Claude's line wrapping and padding removed, and a notice confirms each copy.
- Token counts match the terminal while Claude is streaming.
- An Unreal Editor only holds builds from other projects, and only while a session works in its project. A turn that ends releases its locks, and the terminal menu can run a held command now.

### 0.1.0 (2026-11-28)

- **Open with Clod** in Explorer's menu, and a Start menu shortcut.
- Sidebar of open sessions grouped by project, with rename, drag to reorder, right-click to copy the session name (what other sessions message it by), and sessions reopened on launch.
- Session states: working (with time and tokens), needs your answer, finished, idle, queued. Sounds, repeat reminders and window flash for sessions that need you.
- Queue a prompt to run when another session finishes.
- Unattended mode: Claude decides instead of asking and lists its decisions afterwards.
- Per-project overseer session that can read, prompt and queue the project's other sessions.
- Unreal build and perf coordination between sessions.
- Preferences: permission mode (asked on first launch), sounds, output device, the feedback survey, and coordination rules.
- Copy and paste with Ctrl+C/Ctrl+V and Shift+Insert, including images and copied files; copy on select; a right-click terminal menu; Shift+Enter for a new line.
- Projects stay in the sidebar until you close them.
