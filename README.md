# chat-pins

A [Claude Code](https://code.claude.com) mod that keeps what you lose in a long chat in a side pane:

- **Links pinned on top.** Every link from your prompts and Claude's replies, newest first (`›` yours, `‹` Claude's). Links already in the chat are picked up when the mod loads.
- **Chat title, always visible.** In the pane and in one row above the prompt, so it shows even when the terminal is too narrow for a pane.
- **Compaction indicator.** `⟳ идёт саммари…` in the pane, the band and the status line while the conversation is being summarized, then the time of the last summary.
- **The whole todo list.** Every item from `TodoWrite` or the Task tools, with `✓` done, `▶` in progress, `○` pending, and `done/total` above the prompt.
- **Reminders with a chime.** Ask Claude "напомни мне…" / "remind me…": it saves the reminder through the mod's `remind` tool. The reminder plays a chime and shows up at the next start of Claude Code, or at a given time if a session is running then. Press `✓` next to it in the pane to dismiss it.

The interface text is in Russian.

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
| `/chat-pins links` | Prints every pinned link (the pane shows the newest 15) |
| `/chat-pins clear` | Unpins all links |
| `/chat-pins done` | Removes reminders that have already rung |

## Notes

- The pane opens by itself where the terminal is wide enough for a side pane; otherwise run `/chat-pins`. The row above the prompt is always there.
- The chime plays with `afplay`, so it sounds on macOS only. Elsewhere the reminder still shows.
- Reminders are kept across sessions by Claude Code's plugin store on your machine. Links and todos are kept with the conversation, so `/resume` brings them back.
- The mod makes no network requests.

## Development

```
claude plugin validate .
claude plugin test .
```

## License

MIT
