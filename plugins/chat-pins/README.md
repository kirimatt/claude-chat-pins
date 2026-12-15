# chat-pins

A [Claude Code](https://code.claude.com) mod that keeps what you lose in a long chat in a side pane:

- **Pinned decisions on top.** Say "pin this" / "закрепи" and Claude pins a one-line decision through the mod's `pin` tool, or pin it yourself with `/pins add <text>`. Each pin is shown whole, wrapped over as many lines as it takes, while the rows last; then `+N more`. `/pins` moves, edits and removes them, and `/pins short` has Claude shorten the long ones. Pins are kept with the conversation, and every compaction is told to keep them word for word in its summary.
- **Context fill.** `context ▰▰▰▰▰▰▰▱▱▱ 73%` in the pane head and above the prompt, yellow from 65%, red from 85%, so you see a compaction coming.
- **Links pinned on top.** Every link from your prompts and Claude's replies, newest first (`›` yours, `‹` Claude's). Each link is listed once: named again, it moves to the top. Addresses that differ only in `http`/`https`, `www.`, a trailing slash or letter case count as one link. Links already in the chat are picked up when the mod loads or the chat is resumed. `/links` prints them all, newest first, and `/links hosts` grouped by host, with the pane's numbers.
- **Chat title, always visible.** In the pane and in one row above the prompt, so it shows even when the terminal is too narrow for a pane. The title is the name Claude Code gives the session, as `/resume` lists it: yours from `/rename`, else its own. Until there is one, it is the chat's first prompt.
- **Compaction indicator.** `⟳ compacting…` in the pane, the row above the prompt and the status line while the conversation is being compacted, then `compacted HH:MM`, the time of the last compaction.
- **The whole todo list.** Every item from Claude Code's own todo tools (`TodoWrite` or the Task tools), each shown whole, wrapped like pins: in the order they go: done (`✓`), under way (`▶`), next (`○`). Done ones show only in lines left over, the latest nearest the one under way, so the oldest go out of sight first. `+N more` counts the open ones out of sight. `/todos` changes the list, and Claude can change pins and todos itself with its `manage` tool. Where a session has neither, the mod gives Claude a `todos` tool of its own that writes the same list.
- **The plan file.** A `PLAN.md` or `TODO.md` in the project root (or any file you name) shows as a plan: progress, then what is under way and the next open items under their headings. Items are markdown task lines, `- [ ]` open, `- [x]` done, `- [~]` under way; lines marked ✅ ✓ ☐ ⬜ count too. It follows the file as it changes.
- **Reminders with a chime.** Ask Claude "remind me…" in any language: it saves the reminder through the mod's `remind` tool. The reminder plays a chime and shows up at the next start of Claude Code, or at a given time if a session is running then. Press `✓` next to it in the pane to dismiss it.

On a wide pane links sit on the left and reminders and todos on the right; on a narrow one they stack.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install chat-pins --marketplace Kirimatt/claude-chat-pins
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install chat-pins --marketplace Kirimatt/claude-chat-pins
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `Kirimatt/claude-chat-pins`, then Add plugin.

Needs Claude Code 2.1.289 or newer: mods are in early access.

## Commands

| Command | What it does |
| --- | --- |
| `/chat-pins` | Opens the pane |
| `/pins` | Lists the pins |
| `/pins add <text>` | Pins a line (also `/chat-pins pin <text>`) |
| `/pins rm N` | Unpins pin N (also `/chat-pins unpin N`) |
| `/pins mv N M` | Moves pin N to place M |
| `/pins edit N <text>` | Rewrites pin N |
| `/pins short [N]` | Claude (Haiku, on your own account, counted in `/cost`) shortens pin N, or every pin over 60 characters |
| `/todos` | Lists the todos, numbered as in the pane |
| `/todos add <text>` | Adds a todo, to do next |
| `/todos rm N` / `mv N M` / `edit N <text>` | Removes, moves or rewrites todo N |
| `/todos start N` / `done N` / `undo N` | Marks todo N under way, done, or open again |
| `/todos short [N]` / `full [N]` | Claude (Haiku) shortens todo N, or every one over 60 characters, in the pane only; `full` shows it whole again. The step Claude works on keeps its words |
| `/links` | Prints every link, newest first, numbered as in the pane |
| `/links hosts` | Prints every link grouped by host, hosts with most links first |
| `/links open N` | Opens link number N in your browser (also `/chat-pins open N`) |
| `/chat-pins plan` | Says which plan file is shown |
| `/chat-pins plan <path>` | Shows that file as the plan, relative to the project root or absolute |
| `/chat-pins plan auto` / `off` | Finds `PLAN.md` / `TODO.md` again, or hides the plan |
| `/chat-pins clear` | Unpins all links; they stay unpinned after a reload, and one comes back when named again |
| `/chat-pins done` | Removes reminders that have already rung |

## Notes

- The pane opens by itself where the terminal is wide enough for a side pane; otherwise run `/chat-pins`. The row above the prompt is always there.
- Links are drawn as terminal hyperlinks: click them in terminals that support OSC 8 links (iTerm2, Ghostty, kitty, WezTerm, VS Code). Elsewhere, such as Apple's Terminal, use `/links open N`. A link too long for its column is cut, without its scheme, and drawn as plain text, not a link: open it with `/links open N`.
- The chime is three bell notes the mod makes in code as a short WAV clip; it ships no sound file. Claude Code plays it with `afplay`, so it sounds on macOS only. Elsewhere the reminder still shows.
- Reminders are kept across sessions by Claude Code's plugin store on your machine. Links and todos are kept with the conversation, so `/resume` brings them back.

## What it reads, runs and sends

Everything stays on your machine, with one exception you start yourself.

- **Reads** the current conversation through Claude Code: its messages (for links and the first prompt), its todo tool calls, its context usage. It also reads the session's own transcript file, at the path Claude Code gives the mod, and keeps only its `custom-title` and `ai-title` lines: the name Claude Code gave the session. It reads no other file of yours, no settings, keys or environment variables. And it reads the plan file in the project root (`PLAN.md`, `TODO.md` and the like) or the file you name with `/chat-pins plan <path>`.
- **Keeps** pins, links, todos and the title with the conversation, and reminders in Claude Code's plugin store on your machine. It writes no files.
- **Runs** one program, only when you ask: `/links open N` hands that one link to your system's opener, `open <url>` on macOS, `explorer.exe <url>` on Windows, `xdg-open <url>` elsewhere, so it opens in your browser. Nothing else is ever run.
- **Sends** nothing over the network itself and contacts no host. The exceptions are `/pins short` and `/todos short`: they send the text of the pins or todos being shortened to Claude (Haiku) through `$.model.complete`, Claude Code's own API client, to the Anthropic API Claude Code already uses, on your account; the cost shows in `/cost`.
- **Shows** reminders as a toast and, through `$.ui.notify`, as a desktop notification from Claude Code, with the reminder's text.
- **Hooks**, and what each does:
  - `command.run`, on its own four commands only (`chat-pins`, `pins`, `todos`, `links`): answers them. It does not touch any other command.
  - `classic.SessionStart` and `classic.UserPromptSubmit`: reads `session_title`, the name Claude Code gives the chat, and passes the event on unchanged. It changes no settings, instructions, hooks or tool descriptions.
  - `session.compact`: adds one line to the compaction's instructions asking it to keep the pins word for word, then lets the compaction run.
  - `session.append`: reads each new prompt and reply for links; the row is stored unchanged.
  - `tool.call` on `TodoWrite`, `TaskCreate`, `TaskUpdate`, `TaskList`: reads the todo list from the call and its result; the call runs unchanged.
  - `tool.run` on its own `pin`, `remind`, `manage` and `todos` tools: runs them.
  - `turn.complete`: refreshes the context meter and the session name.
  - `ui.render` for its own pane and the row above the prompt, and `ui.open` / `ui.close` of its own pane: draws them.
- **Adds** tools Claude can call in this chat (`pin`, `remind`, `manage` for pins and todos, and `todos` where Claude Code has no todo tool of its own) and the commands `/chat-pins`, `/pins`, `/todos` and `/links`. It changes no settings or permissions.

## Development

The plugin is in `plugins/chat-pins` of [the repository](https://github.com/Kirimatt/claude-chat-pins); its tests are in `dev/`, kept out of the plugin. `dev/test.sh` validates the plugin and runs the tests on a temporary copy of both.

## License

MIT
