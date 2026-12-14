import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register } from 'claude-code'

import type { ChatTitle, Compaction, PinnedLink, Reminder, Todo, TodoStatus } from '../types'

const PANE = 'chat-pins'
const PANE_TITLE = 'Чат'
const MAX_LINKS = 200
const SHOWN_LINKS = 15

// Bump a tag when that value's fields change: a reload keeps what an older
// version stored, and the tag makes the new code start from `initial`.
const links = atom({ plugin: 'chat-pins', key: 'links' } as const, [] as PinnedLink[], {
  shape: 'links-1',
})
const todos = atom({ plugin: 'chat-pins', key: 'todos' } as const, [] as Todo[], {
  shape: 'todos-1',
})
const title = atom(
  { plugin: 'chat-pins', key: 'title' } as const,
  { text: '', isGuess: true } as ChatTitle,
  { shape: 'title-1' },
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
const STORE_KEY = 'reminders'
const TOOL = 'remind'
const CHIME = { asset: 'sounds/chime.wav' }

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
  const found = text.match(URL_RE) ?? []

  return found.map(url => url.replace(TRAILING, '')).filter(url => url.length > 10)
}

function guessTitle(prompt: string): string {
  const line = prompt.replace(/\s+/g, ' ').trim()

  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}

function clock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function cut(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text
}

function when(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${clock(ms)}`
}

const MARK: Record<TodoStatus, string> = { completed: '✓', in_progress: '▶', pending: '○' }

async function loadReminders($: Pick<CoreEngineInterface, 'state' | 'store'>): Promise<Reminder[]> {
  const stored = await $.store.get(STORE_KEY)

  return Array.isArray(stored) ? (stored as Reminder[]) : []
}

async function saveReminders(
  $: Pick<CoreEngineInterface, 'state' | 'store'>,
  change: (list: Reminder[]) => Reminder[],
): Promise<Reminder[]> {
  const list = change(await loadReminders($))
  await $.store.set(STORE_KEY, list)
  await update($, reminders, () => list)

  return list
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'chat-pins',
      description:
        'Панель: название чата, саммари, туду, ссылки, напоминания. links — все ссылки, clear — очистить ссылки, done — убрать сработавшие напоминания',
      argumentHint: '[links|clear|done]',
    })
    await $.tool.register({
      name: TOOL,
      title: 'Напоминание',
      isDeferred: false,
      description:
        'Saves a reminder for the person. When it fires Claude Code plays a chime and shows it: ' +
        'at the next start of Claude Code, or at `at` if given (in a running session). ' +
        'Write `text` in the language the person used.',
      whenToUse: 'The person asks to be reminded of something ("напомни мне", "remind me").',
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
    void $.ui.open({ id: PANE, title: PANE_TITLE })

    const ran = await next(e)

    // A conversation already under way (a resume, the mod's first load):
    // pin the links it holds, once, while nothing is pinned yet.
    if ((await read($, links)).length === 0) {
      const past = await $.session.messages({ last: 1000 })
      if (!('deny' in past)) {
        const at = await $.clock.now()
        const seen = new Set<string>()
        const found: PinnedLink[] = []
        for (const one of past) {
          for (const url of urlsIn(one.text ?? '')) {
            if (seen.has(url)) continue
            seen.add(url)
            found.push({ url, from: one.role === 'user' ? 'user' : 'claude', at })
          }
        }
        if (found.length > 0) {
          await update($, links, list => (list.length === 0 ? found.slice(-MAX_LINKS) : list), {
            lasts: 'transcript',
          })
        }
      }
    }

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
        void $.ui.notify(`🔔 ${one.text}`, { title: 'Напоминание' })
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
    const one: Reminder = { id: `${now}-${Math.floor(Math.random() * 1e6)}`, text, createdAt: now, dueAt }
    await saveReminders($, all => [...all, one])

    return {
      result: dueAt === undefined
        ? `Saved. It rings at the next start of Claude Code.`
        : `Saved. It rings at ${new Date(dueAt).toISOString()} if a session is running then, else at the next start.`,
    }
  })

  on('command.run', { command: 'chat-pins' }, async ($, e) => {
    if (e.args.trim() === 'links') {
      const all = await read($, links)

      return {
        text:
          all.length === 0
            ? 'Ссылок пока нет.'
            : [...all].reverse().map((one, i) => `${i + 1}. ${one.url}`).join('\n'),
      }
    }
    if (e.args.trim() === 'done') {
      const left = await saveReminders($, all => all.filter(one => one.firedAt === undefined))

      return { text: `Сработавшие напоминания убраны. Осталось: ${left.length}.` }
    }
    if (e.args.trim() === 'clear') {
      await update($, links, () => [], { lasts: 'transcript' })

      return { text: 'Ссылки очищены.' }
    }
    await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true })

    return { text: 'Панель открыта.' }
  })

  // The chat title: the engine's, else the first prompt as a stand-in.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.session_title) {
      await update($, title, () => ({ text: e.session_title ?? '', isGuess: false }))
    }

    return next(e)
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const named = e.session_title?.trim()
    if (named) {
      await update($, title, () => ({ text: named, isGuess: false }))
    } else {
      await update($, title, now =>
        now.text === '' && e.prompt.trim() !== ''
          ? { text: guessTitle(e.prompt), isGuess: true }
          : now,
      )
    }

    return next(e)
  })

  // Compaction of the main conversation.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const label = e.trigger === 'precompute' ? 'саммари готовится заранее…' : 'идёт саммари…'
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
        await update(
          $,
          links,
          list => {
            const fresh = found.filter(
              (url, i) => found.indexOf(url) === i && !list.some(one => one.url === url),
            )

            return [...list, ...fresh.map(url => ({ url, from, at }))].slice(-MAX_LINKS)
          },
          { lasts: 'transcript' },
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
          <Text bold>{name.text === '' ? 'Без названия' : name.text}</Text>
          {job.isRunning && <Text color="yellow">{'  ⟳ саммари…'}</Text>}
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
    const name = await read($, title)
    const job = await read($, compaction)
    const list = await read($, todos)
    const pinned = await read($, links)
    const done = list.filter(one => one.status === 'completed').length
    const notes = await read($, reminders)

    return (
      <Box flexDirection="column">
        <Text bold wrap="wrap">
          {name.text === '' ? 'Без названия' : name.text}
        </Text>
        {name.isGuess && name.text !== '' && <Text dimColor>(по первому сообщению)</Text>}

        {job.isRunning ? (
          <Text color="yellow">
            {job.trigger === 'precompute' ? '⟳ саммари готовится заранее…' : '⟳ идёт саммари…'}
          </Text>
        ) : (
          job.finishedAt !== undefined && (
            <Text dimColor>последнее саммари в {clock(job.finishedAt)}</Text>
          )
        )}

        <Text> </Text>
        <Text bold>Ссылки {pinned.length > 0 ? pinned.length : ''}</Text>
        {pinned.length === 0 && <Text dimColor>пока нет</Text>}
        {[...pinned].reverse().slice(0, SHOWN_LINKS).map(one => (
          <Box>
            <Text dimColor>{one.from === 'user' ? '› ' : '‹ '}</Text>
            <Link href={one.url} label={cut(one.url.replace(/^https?:\/\//, ''), width - 3)} />
          </Box>
        ))}
        {pinned.length > SHOWN_LINKS && (
          <Text dimColor>ещё {pinned.length - SHOWN_LINKS}: /chat-pins links</Text>
        )}

        {notes.length > 0 && (
          <Box flexDirection="column">
            <Text> </Text>
            <Text bold>Напоминания</Text>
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
        )}

        <Text> </Text>
        <Text bold>
          Задачи {list.length > 0 ? `${done}/${list.length}` : ''}
        </Text>
        {list.length === 0 && <Text dimColor>пока нет</Text>}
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
  })
}
