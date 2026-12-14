import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register } from 'claude-code'

import type { ChatTitle, Compaction, PinnedLink, Plan, PlanItem, Reminder, Todo, TodoStatus } from '../types'

const PANE = 'chat-pins'
const PANE_TITLE = 'Chat'
const MAX_LINKS = 200
const SHOWN_LINKS = 15
const TITLE_MAX = 500
// From this width up the pane lays its sections out side by side.
const WIDE = 90

// Bump a tag when that value's fields change: a reload keeps what an older
// version stored, and the tag makes the new code start from `initial`.
const links = atom({ plugin: 'chat-pins', key: 'links' } as const, [] as PinnedLink[], {
  shape: 'links-1',
})
const cleared = atom({ plugin: 'chat-pins', key: 'cleared' } as const, [] as string[], {
  shape: 'cleared-1',
})
const todos = atom({ plugin: 'chat-pins', key: 'todos' } as const, [] as Todo[], {
  shape: 'todos-1',
})
const title = atom(
  { plugin: 'chat-pins', key: 'title' } as const,
  { text: '', isGuess: true } as ChatTitle,
  { shape: 'title-2' },
)
const compaction = atom(
  { plugin: 'chat-pins', key: 'compaction' } as const,
  { isRunning: false } as Compaction,
  { shape: 'compaction-1' },
)
// Reminders outlive the session: `$.store` keeps them, the atom mirrors them
// for drawing.
const reminders = atom({ plugin: 'chat-pins', key: 'reminders' } as const, [] as Reminder[], {
  shape: 'reminders-1',
})
// The plan file: '' finds one by name in the project root, 'off' shows none,
// anything else is the path the person gave.
const planPath = atom({ plugin: 'chat-pins', key: 'planPath' } as const, '', {
  shape: 'planPath-1',
})
const plan = atom(
  { plugin: 'chat-pins', key: 'plan' } as const,
  { path: null, name: '', mtimeMs: 0, items: [] } as Plan,
  { shape: 'plan-1' },
)
const PLAN_NAMES = ['PLAN.md', 'plan.md', 'TODO.md', 'todo.md', 'TODO', 'docs/PLAN.md', 'docs/TODO.md']
const PLAN_SHOWN = 10
const CHECKBOX = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX~\/-])\]\s+(.+?)\s*$/
const MARKED = /^\s*(?:[-*+]\s+)?(✅|✔️|✔|✓|☑️|☑|☐|⬜|🔲|🔄|⏳)\s+(.+?)\s*$/u
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/

const STORE_KEY = 'reminders'
const TOOL = 'remind'
const TODO_TOOL = 'todos'
const CHIME = { asset: 'sounds/chime.wav' }

type Engine = Pick<CoreEngineInterface, 'state' | 'store'>

const URL_RE = /https?:\/\/[^\s<>"'`()[\]{}]+/g
const TRAILING = /[.,;:!?*_~]+$/

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map(block =>
      block && typeof block === 'object' && (block as { type?: unknown }).type === 'text'
        ? String((block as { text?: unknown }).text ?? '')
        : '',
    )
    .join('\n')
}

function urlsIn(text: string): string[] {
  const found = (text.match(URL_RE) ?? []).map(url => url.replace(TRAILING, ''))

  return found.filter((url, i) => url.length > 10 && found.indexOf(url) === i)
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()

  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function clock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function when(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${clock(ms)}`
}

function cut(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text
}

// Markdown task items: `[ ]` pending, `[x]` done, `[~]`, `[/]` or `[-]` in
// progress; also lines marked ✅ ✓ (done), ☐ ⬜ (open), 🔄 ⏳ (under way).
// The heading above an item names its section.
function parsePlan(text: string): PlanItem[] {
  const items: PlanItem[] = []
  let section: string | undefined
  let fence = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const heading = HEADING.exec(line)
    if (heading) {
      section = heading[1] ?? section
      continue
    }
    const box = CHECKBOX.exec(line)
    if (box) {
      const mark = box[1]
      const status: TodoStatus =
        mark === 'x' || mark === 'X' ? 'completed' : mark === ' ' ? 'pending' : 'in_progress'
      items.push({ text: box[2] ?? '', status, section })
      continue
    }
    const marked = MARKED.exec(line)
    if (marked) {
      const mark = marked[1] ?? ''
      const status: TodoStatus = ['☐', '⬜', '🔲'].includes(mark)
        ? 'pending'
        : ['🔄', '⏳'].includes(mark)
          ? 'in_progress'
          : 'completed'
      items.push({ text: marked[2] ?? '', status, section })
    }
  }

  return items
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)
}

const MARK: Record<TodoStatus, string> = { completed: '✓', in_progress: '▶', pending: '○' }

async function loadReminders($: Engine): Promise<Reminder[]> {
  const stored = await $.store.get(STORE_KEY)

  return Array.isArray(stored) ? (stored as Reminder[]) : []
}

async function saveReminders(
  $: Engine,
  change: (list: Reminder[]) => Reminder[],
): Promise<Reminder[]> {
  const list = change(await loadReminders($))
  await $.store.set(STORE_KEY, list)
  await update($, reminders, () => list)

  return list
}

// Adds links in the order given, oldest first, leaving out those pinned
// already and those the person cleared.
async function pin($: Engine, found: PinnedLink[]): Promise<void> {
  if (found.length === 0) return

  const gone = new Set(await read($, cleared))
  await update(
    $,
    links,
    list => {
      const have = new Set(list.map(one => one.url))
      const fresh = found.filter(one => !have.has(one.url) && !gone.has(one.url))

      return fresh.length === 0 ? list : [...list, ...fresh].slice(-MAX_LINKS)
    },
    { lasts: 'transcript' },
  )
}

type PlanEngine = Pick<CoreEngineInterface, 'state' | 'fs' | 'session'>

// Finds the plan file and reads it again when it changed on disk.
async function refreshPlan($: PlanEngine): Promise<void> {
  const chosen = await read($, planPath)
  const now = await read($, plan)
  if (chosen === 'off') {
    if (now.path !== null) await update($, plan, () => ({ path: null, name: '', mtimeMs: 0, items: [] }))

    return
  }

  const root = await $.session.root()
  const candidates =
    chosen !== '' ? [isAbsolute(chosen) ? chosen : `${root}/${chosen}`] : PLAN_NAMES.map(name => `${root}/${name}`)
  for (const path of candidates) {
    const stat = await $.fs.stat(path).catch(() => null)
    if (!stat || stat.kind !== 'file') continue
    if (now.path === path && now.mtimeMs === stat.mtimeMs) return

    const text = await $.fs.read(path)
    const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    await update($, plan, () => ({ path, name, mtimeMs: stat.mtimeMs, items: parsePlan(text) }))

    return
  }
  if (now.path !== null) await update($, plan, () => ({ path: null, name: '', mtimeMs: 0, items: [] }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'chat-pins',
      description:
        'Pane with the chat title, compaction, todos, plan, links and reminders. open N: open link N; links: every link; clear: unpin links; done: drop reminders that rang; plan <path|auto|off>: which plan file to show',
      argumentHint: '[open N|links|clear|done|plan <path|auto|off>]',
    })
    await $.tool.register({
      name: TOOL,
      title: 'Reminder',
      isDeferred: false,
      description:
        'Saves a reminder for the person. When it fires Claude Code plays a chime and shows it: ' +
        'at the next start of Claude Code, or at `at` if given (in a running session). ' +
        'Write `text` in the language the person used.',
      whenToUse: 'The person asks to be reminded of something ("remind me", "напомни мне").',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to remind about, short.' },
          at: {
            type: 'string',
            description:
              'Optional ISO 8601 date-time with offset for a timed reminder. Leave out to remind at the next start.',
          },
        },
        required: ['text'],
      },
    })
    // Sessions without TodoWrite or the Task tools get the mod's own list.
    const builtIn = (await $.tool.list()).some(
      tool => tool.name === 'TodoWrite' || tool.name === 'TaskCreate',
    )
    if (!builtIn) {
      await $.tool.register({
        name: TODO_TOOL,
        title: 'Todos',
        isDeferred: false,
        description:
          'Writes the todo list the person sees in the chat-pins pane, replacing it whole. ' +
          'Use it for work of three or more steps: list the steps, keep exactly one in_progress, ' +
          'mark each completed as soon as it is done, and send the whole list each time.',
        whenToUse: 'A task has several steps, or the person gives a list of things to do.',
        inputSchema: {
          type: 'object',
          properties: {
            todos: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  content: { type: 'string', description: 'The step, imperative ("Run the tests").' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
                  activeForm: { type: 'string', description: 'The step while it runs ("Running the tests").' },
                },
                required: ['content', 'status'],
              },
            },
          },
          required: ['todos'],
        },
      })
    }
    void $.ui.open({ id: PANE, title: PANE_TITLE })

    const ran = await next(e)

    // A conversation under way (a resume, a reload, the mod's first load):
    // pin the links it holds and name it after its first prompt.
    const past = await $.session.messages({ last: 2000 })
    if (!('deny' in past)) {
      const at = await $.clock.now()
      const found: PinnedLink[] = []
      for (const one of past) {
        for (const url of urlsIn(one.text ?? '')) {
          found.push({ url, from: one.role === 'user' ? 'user' : 'claude', at })
        }
      }
      await pin($, found)

      const first = past.find(one => one.role === 'user' && (one.text ?? '').trim() !== '')
      if (first) {
        await update($, title, now =>
          now.isGuess ? { text: oneLine(first.text ?? '', TITLE_MAX), isGuess: true } : now,
        )
      }
    }

    await refreshPlan($).catch(() => undefined)
    $.clock.every(5_000, () => refreshPlan($).catch(() => undefined))

    // Due reminders ring at start; the rest wait for their time.
    const now = await $.clock.now()
    const list = await saveReminders($, all => all)
    const due = list.filter(one => one.dueAt === undefined || one.dueAt <= now)
    if (due.length > 0) {
      void $.audio.play(CHIME).catch(() => undefined)
      $.ui.toast(`🔔 ${due.map(one => one.text).join(' · ')}`)
      await saveReminders($, all =>
        all.map(one => (due.some(d => d.id === one.id) ? { ...one, firedAt: now } : one)),
      )
    }
    $.clock.every(30_000, async () => {
      const at = await $.clock.now()
      const fresh = (await loadReminders($)).filter(
        one => one.dueAt !== undefined && one.dueAt <= at && one.firedAt === undefined,
      )
      if (fresh.length === 0) return
      void $.audio.play(CHIME).catch(() => undefined)
      for (const one of fresh) {
        void $.ui.notify(`🔔 ${one.text}`, { title: 'Reminder' })
      }
      await saveReminders($, all =>
        all.map(one => (fresh.some(f => f.id === one.id) ? { ...one, firedAt: at } : one)),
      )
    })

    return ran
  })

  on('tool.run', { tool: /^mcp__chat-pins__remind$/ }, async ($, e) => {
    const input = e as unknown as { text?: unknown; at?: unknown }
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (text === '') return { deny: 'text is empty' }

    let dueAt: number | undefined
    if (typeof input.at === 'string' && input.at.trim() !== '') {
      dueAt = Date.parse(input.at)
      if (Number.isNaN(dueAt)) return { deny: `cannot read the date: ${input.at}` }
    }
    const now = await $.clock.now()
    const one: Reminder = {
      id: `${now}-${Math.floor(Math.random() * 1e6)}`,
      text,
      createdAt: now,
      dueAt,
    }
    await saveReminders($, all => [...all, one])

    return {
      result:
        dueAt === undefined
          ? 'Saved. It rings at the next start of Claude Code.'
          : `Saved. It rings at ${new Date(dueAt).toISOString()} if a session is running then, else at the next start.`,
    }
  })

  on('tool.run', { tool: /^mcp__chat-pins__todos$/ }, async ($, e) => {
    const input = e as unknown as { todos?: unknown }
    if (!Array.isArray(input.todos)) return { deny: 'todos must be a list' }

    const list: Todo[] = []
    for (const [i, one] of input.todos.entries()) {
      const item = one as { content?: unknown; status?: unknown; activeForm?: unknown }
      const status = item.status
      if (typeof item.content !== 'string' || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) {
        return { deny: `item ${i + 1} needs content and a status of pending, in_progress or completed` }
      }
      list.push({
        id: String(i),
        text: item.content,
        active: typeof item.activeForm === 'string' ? item.activeForm : undefined,
        status,
      })
    }
    await update($, todos, () => list, { lasts: 'transcript' })
    const done = list.filter(one => one.status === 'completed').length

    return { result: `Todo list saved: ${done}/${list.length} done.` }
  })

  on('command.run', { command: 'chat-pins' }, async ($, e) => {
    const arg = e.args.trim()
    const opening = /^open\s+(\d+)$/.exec(arg)
    if (opening) {
      const all = [...(await read($, links))].reverse()
      const one = all[Number(opening[1]) - 1]
      if (!one) return { text: `No link ${opening[1]}: there are ${all.length}.` }

      const { platform } = await $.session.info()
      const argv =
        platform === 'macos'
          ? ['open', one.url]
          : platform === 'windows'
            ? ['cmd', '/c', 'start', '', one.url]
            : ['xdg-open', one.url]
      const ran = await $.process.run(argv)

      return { text: ran.exitCode === 0 ? `Opened ${one.url}` : `Could not open ${one.url}` }
    }
    const planArg = /^plan(?:\s+(.+))?$/.exec(arg)
    if (planArg) {
      const asked = planArg[1]?.trim()
      if (asked !== undefined) {
        await update($, planPath, () => (asked === 'auto' ? '' : asked), { lasts: 'transcript' })
      }
      await refreshPlan($)
      const shown = await read($, plan)
      const chosen = await read($, planPath)
      if (chosen === 'off') return { text: 'Plan hidden. /chat-pins plan auto finds one again.' }
      if (shown.path === null) {
        return {
          text:
            chosen === ''
              ? `No plan file found in the project root (looked for ${PLAN_NAMES.join(', ')}). /chat-pins plan <path> sets one.`
              : `No file at ${chosen}.`,
        }
      }
      const done = shown.items.filter(one => one.status === 'completed').length

      return { text: `Plan: ${shown.path}, ${done}/${shown.items.length} done.` }
    }
    if (arg === 'links') {
      const all = await read($, links)

      return {
        text:
          all.length === 0
            ? 'No links yet.'
            : [...all].reverse().map((one, i) => `${i + 1}. ${one.url}`).join('\n'),
      }
    }
    if (arg === 'done') {
      const left = await saveReminders($, all => all.filter(one => one.firedAt === undefined))

      return { text: `Reminders that rang are gone. ${left.length} left.` }
    }
    if (arg === 'clear') {
      const all = await read($, links)
      await update($, cleared, list => [...new Set([...list, ...all.map(one => one.url)])], {
        lasts: 'transcript',
      })
      await update($, links, () => [], { lasts: 'transcript' })

      return { text: 'Links unpinned.' }
    }
    await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true })

    return { text: 'Pane opened.' }
  })

  // The row above the prompt depends on whether the pane is seen.
  on('ui.close', async ($, e, next) => {
    const closed = await next(e)
    if (e.id === PANE) $.ui.invalidate('ui.render')

    return closed
  })

  on('ui.open', async ($, e, next) => {
    const opened = await next(e)
    if (e.id === PANE) $.ui.invalidate('ui.render')

    return opened
  })

  // The chat title: the engine's when it has one, else the first prompt.
  on('classic.SessionStart', async ($, e, next) => {
    const named = e.session_title?.trim()
    if (named) await update($, title, () => ({ text: named, isGuess: false }))

    return next(e)
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const named = e.session_title?.trim()
    if (named) {
      await update($, title, () => ({ text: named, isGuess: false }))
    } else if (e.prompt.trim() !== '') {
      await update($, title, now =>
        now.text === '' ? { text: oneLine(e.prompt, TITLE_MAX), isGuess: true } : now,
      )
    }

    return next(e)
  })

  // Compaction of the main conversation.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const label = e.trigger === 'precompute' ? 'summary in the background…' : 'summarizing…'
    await update($, compaction, now => ({ ...now, isRunning: true, trigger: e.trigger }))
    $.ui.status(`⟳ ${label}`)
    try {
      return await next(e)
    } finally {
      const at = await $.clock.now()
      await update($, compaction, now => ({ ...now, isRunning: false, finishedAt: at }))
      $.ui.status(undefined)
    }
  })

  // Links from the person's prompts and Claude's replies on the main thread.
  on('session.append', { door: ['prompt', 'response'] }, async ($, e, next) => {
    if (e.agentId === undefined) {
      const found = urlsIn(textOf(e.message.content))
      if (found.length > 0) {
        const at = await $.clock.now()
        const from: PinnedLink['from'] = e.door === 'prompt' ? 'user' : 'claude'
        await pin(
          $,
          found.map(url => ({ url, from, at })),
        )
      }
    }

    return next(e)
  })

  // The todo list: TodoWrite replaces it whole; the Task tools edit it.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined && ran.deny === undefined && ran.isError !== true) {
      const list: Todo[] = e.todos.map((one, i) => ({
        id: String(i),
        text: one.content,
        active: one.activeForm,
        status: one.status,
      }))
      await update($, todos, () => list, { lasts: 'transcript' })
    }

    return ran
  })

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true && ran.result) {
      const task = ran.result.task
      await update(
        $,
        todos,
        list => [
          ...list.filter(one => one.id !== task.id),
          { id: task.id, text: task.subject, active: e.activeForm, status: 'pending' as const },
        ],
        { lasts: 'transcript' },
      )
    }

    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true && ran.result?.success) {
      const asked = e.status
      const status: TodoStatus | undefined = asked === 'deleted' ? undefined : asked
      await update(
        $,
        todos,
        list =>
          asked === 'deleted'
            ? list.filter(one => one.id !== e.taskId)
            : list.map(
                (one): Todo =>
                  one.id === e.taskId
                    ? {
                        ...one,
                        text: e.subject ?? one.text,
                        active: e.activeForm ?? one.active,
                        status: status ?? one.status,
                      }
                    : one,
              ),
        { lasts: 'transcript' },
      )
    }

    return ran
  })

  on('tool.call', { tool: 'TaskList' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true && ran.result) {
      const tasks = ran.result.tasks
      await update(
        $,
        todos,
        list =>
          tasks.map(task => ({
            id: task.id,
            text: task.subject,
            active: list.find(one => one.id === task.id)?.active,
            status: task.status,
          })),
        { lasts: 'transcript' },
      )
    }

    return ran
  })

  // One row above the prompt: always visible, even where the pane has no room.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    // The pane shows all of this; the row stands in only while it is not seen.
    const panes = await $.ui.panes()
    if (panes.some(pane => pane.id === PANE && pane.isShown && pane.isPlaced)) return next(e)

    const name = await read($, title)
    const job = await read($, compaction)
    const list = await read($, todos)
    if (name.text === '' && !job.isRunning && list.length === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const done = list.filter(one => one.status === 'completed').length
    const current = list.find(one => one.status === 'in_progress')

    return (
      <Box>
        <Text wrap="truncate">
          <Text bold>{name.text === '' ? 'Untitled chat' : name.text}</Text>
          {job.isRunning && <Text color="yellow">{'  ⟳ summarizing…'}</Text>}
          {list.length > 0 && (
            <Text dimColor>
              {`  ☐ ${done}/${list.length}`}
              {current ? `: ${current.active ?? current.text}` : ''}
            </Text>
          )}
        </Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text, Link } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns ?? e.viewport?.columns ?? 40)
    const isWide = width >= WIDE
    const name = await read($, title)
    const job = await read($, compaction)
    const list = await read($, todos)
    const pinned = await read($, links)
    const notes = await read($, reminders)
    const planned = await read($, plan)
    const done = list.filter(one => one.status === 'completed').length

    // Side by side: links take half the width, todos and reminders the rest.
    const linkColumns = isWide ? Math.floor((width - 4) / 2) : width
    const restColumns = isWide ? width - linkColumns - 4 : width

    const head = (
      <Box flexDirection="row" justifyContent="space-between" columnGap={2}>
        <Box flexGrow={1} flexShrink={1}>
          <Text bold wrap="truncate-end">
            {name.text === '' ? 'Untitled chat' : name.text}
          </Text>
        </Box>
        {job.isRunning ? (
          <Text color="yellow">
            {job.trigger === 'precompute' ? '⟳ summary in the background…' : '⟳ summarizing…'}
          </Text>
        ) : (
          job.finishedAt !== undefined && (
            <Text dimColor>last summary at {clock(job.finishedAt)}</Text>
          )
        )}
      </Box>
    )

    const linkSection = (
      <Box flexDirection="column" width={isWide ? linkColumns : undefined}>
        <Text bold>Links {pinned.length > 0 ? pinned.length : ''}</Text>
        {pinned.length === 0 && <Text dimColor>none yet</Text>}
        {[...pinned]
          .reverse()
          .slice(0, SHOWN_LINKS)
          .map((one, i) => {
            const mark = `${String(i + 1).padStart(2)} ${one.from === 'user' ? '›' : '‹'} `

            return (
              <Box>
                <Text dimColor>{mark}</Text>
                <Link href={one.url} label={cut(one.url, linkColumns - mark.length)} />
              </Box>
            )
          })}
        {pinned.length > 0 && (
          <Text dimColor>
            /chat-pins open N opens one
            {pinned.length > SHOWN_LINKS ? `; ${pinned.length - SHOWN_LINKS} more: /chat-pins links` : ''}
          </Text>
        )}
      </Box>
    )

    const todoSection = (
      <Box flexDirection="column">
        <Text bold>Todos {list.length > 0 ? `${done}/${list.length}` : ''}</Text>
        {list.length === 0 && <Text dimColor>none yet</Text>}
        {list.map(one => (
          <Text
            wrap="wrap"
            dimColor={one.status === 'completed'}
            color={one.status === 'in_progress' ? 'cyan' : undefined}
          >
            {MARK[one.status]} {one.status === 'in_progress' ? (one.active ?? one.text) : one.text}
          </Text>
        ))}
      </Box>
    )

    const planDone = planned.items.filter(one => one.status === 'completed').length
    const planNext = [
      ...planned.items.filter(one => one.status === 'in_progress'),
      ...planned.items.filter(one => one.status === 'pending'),
    ]
    const planSection = planned.path !== null && (
      <Box flexDirection="column">
        <Text bold wrap="truncate-end">
          Plan {planned.items.length > 0 ? `${planDone}/${planned.items.length} ` : ''}
          <Text dimColor>{planned.name}</Text>
        </Text>
        {planned.items.length === 0 && <Text dimColor>no checkboxes in it</Text>}
        {planned.items.length > 0 && planNext.length === 0 && <Text dimColor>all done ✓</Text>}
        {planNext.slice(0, PLAN_SHOWN).map((one, i) => {
          const before = i === 0 ? undefined : planNext[i - 1]?.section
          const isNewSection = one.section !== undefined && one.section !== before

          return (
            <Box flexDirection="column">
              {isNewSection && <Text dimColor wrap="truncate-end">{one.section}</Text>}
              <Text wrap="wrap" color={one.status === 'in_progress' ? 'cyan' : undefined}>
                {MARK[one.status]} {one.text}
              </Text>
            </Box>
          )
        })}
        {planNext.length > PLAN_SHOWN && (
          <Text dimColor>{planNext.length - PLAN_SHOWN} more open</Text>
        )}
      </Box>
    )

    const reminderSection = notes.length > 0 && (
      <Box flexDirection="column">
        <Text bold>Reminders</Text>
        {notes.map(one => (
          <Box>
            <Text
              wrap="wrap"
              color={one.firedAt !== undefined ? 'yellow' : undefined}
              dimColor={one.firedAt === undefined}
            >
              {one.firedAt !== undefined ? '🔔 ' : '⏰ '}
              {one.text}
              {one.dueAt !== undefined && one.firedAt === undefined ? ` (${when(one.dueAt)})` : ''}{' '}
            </Text>
            <Button
              key={`done-${one.id}`}
              label="✓"
              onPress={() => saveReminders($, all => all.filter(r => r.id !== one.id))}
            />
          </Box>
        ))}
      </Box>
    )

    if (isWide) {
      return (
        <Box flexDirection="column" rowGap={1}>
          {head}
          <Box flexDirection="row" columnGap={4}>
            {linkSection}
            <Box flexDirection="column" width={restColumns} rowGap={1}>
              {reminderSection}
              {todoSection}
              {planSection}
            </Box>
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" rowGap={1}>
        {head}
        {linkSection}
        {reminderSection}
        {todoSection}
        {planSection}
      </Box>
    )
  })
}
