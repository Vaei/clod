# Clod

A Windows app that runs your Claude Code sessions side by side. It adds **Open with Clod** to Explorer's right-click menu, shows which sessions need you, queues prompts between sessions, and keeps Unreal builds from colliding.

<img width="1400" height="880" alt="Clod_2026-11-28_09-43-21" src="https://github.com/user-attachments/assets/7fb74c0c-5b40-498e-b12a-c0543fc4f0ef" />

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

**Quitting warns that sessions are working.** Quitting stops them mid-task. They reopen next launch, but the interrupted task doesn't continue on its own.

## Use it

| To | Do |
| --- | --- |
| Start a session in a project | Click **+** on the project header, or press Ctrl+T |
| Add a project | **Add project** at the bottom of the sidebar |
| Switch session | Click it, or press Ctrl+PgUp / Ctrl+PgDn |
| Close a session | **×** on the row, or Ctrl+W |
| Close a project | **×** on its header. A project stays in the sidebar after its last session closes |
| Get a closed session back | `/resume` or `claude --continue` in that folder |
| Rename a session | Double-click its name, or press F2 |
| Copy a session's ID | Right-click the session |
| Reorder | Drag sessions within a project, or drag project headers |
| Copy | Select text; it's copied as you select. Ctrl+C also copies a selection, and without one interrupts Claude |
| Terminal menu | Right-click in the terminal: copy, paste, select all, clear, copy session ID, rename, queue, unattended, close |
| Paste | Ctrl+V or Shift+Insert. Images go to Claude as Alt+V; copied files paste as paths |
| New line in Claude's prompt | Shift+Enter |
| Run a prompt after another session finishes | **Queue prompt** in the title bar, pick the session to wait for, Ctrl+Enter |
| Let Claude decide instead of asking | **Unattended** in the title bar. Its decisions are listed when you turn it off or it finishes |
| Direct a project's sessions from one place | The eye on the project header opens its overseer. Ask it what each session in that project is doing, or to send or queue prompts |
| Change sounds, permissions, the feedback survey and Unreal rules | The gear at the bottom of the sidebar |

Sessions still open when you quit Clod reopen on the next launch.

| State | Shown as |
| --- | --- |
| Working | Spinning ring, with elapsed time and output tokens |
| Needs your answer, or errored | Throbbing amber dot, bold title. Repeats its sound and flashes the window until you look at it |
| Finished | Still teal dot until you have looked at it and moved on. Sounds once |
| Queued | Two bars |
| Idle | Hollow ring |
| Claude exited | Dash |

When two sessions start an Unreal build, the second waits until the first ends, and its row says why. Perf-sensitive runs (Insights traces, game, PIE and benchmark runs) also wait for builds and for each other. Sessions can hold the perf lock across several commands with the `claim_perf_lock` tool.

## Options

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs Clod from source with hot reload |
| `npm run package` | Builds `dist\win-unpacked\Clod.exe` |
| `npm run menu:install` | Adds **Open with Clod** for folders, folder backgrounds and drives, and a Start menu shortcut |
| `npm run menu:uninstall` | Removes it |
| `npm run icon` | Regenerates `build\icon.ico` (needs Python with Pillow) |

Clod keeps its state in `%APPDATA%\Clod`: `prefs.json`, `open.json` (sessions to reopen), `names.json` (your session names) and `claude-hooks.json` (the hooks passed to Claude with `--settings`). Set `CLOD_USER_DATA` to a folder to run a second copy with its own state.

## Changelog

Versions are `major.minor.hotfix` and tagged `vMAJOR.MINOR.HOTFIX`, for example `v0.1.0`. To build one, run `git checkout v0.1.0` before `npm install`. Preferences shows the version you're running.

### 0.1.0 (2026-11-28)

- **Open with Clod** in Explorer's menu, and a Start menu shortcut.
- Sidebar of open sessions grouped by project, with rename, drag to reorder, right-click to copy the session ID, and sessions reopened on launch.
- Session states: working (with time and tokens), needs your answer, finished, idle, queued. Sounds, repeat reminders and window flash for sessions that need you.
- Queue a prompt to run when another session finishes.
- Unattended mode: Claude decides instead of asking and lists its decisions afterwards.
- Per-project overseer session that can read, prompt and queue the project's other sessions.
- Unreal build and perf coordination between sessions.
- Preferences: permission mode (asked on first launch), sounds, output device, the feedback survey, and coordination rules.
- Copy and paste with Ctrl+C/Ctrl+V and Shift+Insert, including images and copied files; copy on select; a right-click terminal menu; Shift+Enter for a new line.
- Projects stay in the sidebar until you close them.
