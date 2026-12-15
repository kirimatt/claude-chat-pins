import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register } from 'claude-code'

import type {
  ChatTitle,
  Compaction,
  ContextFill,
  Pin,
  PinnedLink,
  Plan,
  PlanItem,
  Reminder,
  Todo,
  TodoStatus,
} from '../types'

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
// Shorter wording for todos, for the pane alone, by the text they replace: it
// outlives Claude writing its list again with the same steps.
const todoShorts = atom({ plugin: 'chat-pins', key: 'todoShorts' } as const, {} as Record<string, string>, {
  shape: 'todo-shorts-1',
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

// What the person or Claude pinned in this chat: decisions, agreements, facts.
const pins = atom({ plugin: 'chat-pins', key: 'pins' } as const, [] as Pin[], { shape: 'pins-1' })
const PIN_TOOL = 'pin'
// How full the context window is, as the status line has it.
const context = atom({ plugin: 'chat-pins', key: 'context' } as const, {} as ContextFill, {
  shape: 'context-1',
})

const STORE_KEY = 'reminders'
const TOOL = 'remind'
const TODO_TOOL = 'todos'
const MANAGE_TOOL = 'manage'
// The reminder chime: three bell notes, made here as a 16-bit PCM WAV so the
// mod ships no sound file.
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    out += BASE64[a >> 2]
    out += BASE64[((a & 3) << 4) | (b >> 4)]
    out += i + 1 < bytes.length ? BASE64[((b & 15) << 2) | (c >> 6)] : '='
    out += i + 2 < bytes.length ? BASE64[c & 63] : '='
  }

  return out
}

function chimeWav(): string {
  const rate = 22_050
  const length = Math.round(rate * 0.78)
  const notes = [
    { hz: 1318.51, at: 0 },
    { hz: 1567.98, at: 0.13 },
    { hz: 2093.0, at: 0.26 },
  ]
  const bytes = new Uint8Array(44 + length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, word: string) => {
    for (let i = 0; i < word.length; i++) view.setUint8(at + i, word.charCodeAt(i))
  }
  text(0, 'RIFF')
  view.setUint32(4, 36 + length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, length * 2, true)
  for (let n = 0; n < length; n++) {
    const t = n / rate
    let sample = 0
    for (const note of notes) {
      const since = t - note.at
      if (since < 0) continue
      const fade = Math.exp(-since * 6) * Math.min(1, since * 400)
      sample += fade * (Math.sin(2 * Math.PI * note.hz * since) + 0.3 * Math.sin(4 * Math.PI * note.hz * since))
    }
    view.setInt16(44 + n * 2, Math.max(-1, Math.min(1, sample * 0.3)) * 32_767, true)
  }

  return base64(bytes)
}

let chime: string | undefined
const chimeBase64 = () => (chime ??= chimeWav())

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

// Two addresses are one link when they differ only in scheme, `www.`, a
// trailing slash or letter case.
function linkKey(url: string): string {
  return url
    .replace(/^https?:\/\/(www\.)?/i, '')
    .replace(/\/+(?=[?#]|$)/, '')
    .toLowerCase()
}

// Each link once, where it was last named: a later one moves an earlier one
// of the same address to the newest place, in its latest spelling.
function unique(list: PinnedLink[]): PinnedLink[] {
  const last = new Map<string, number>()
  list.forEach((one, i) => last.set(linkKey(one.url), i))

  return list.filter((one, i) => last.get(linkKey(one.url)) === i)
}

// Adds links in the order given, oldest first; a link named again moves to
// the top. Links the person cleared stay out when the history is read again
// (`isReplay`); named anew, one comes back.
async function pin($: Engine, found: PinnedLink[], isReplay = false): Promise<void> {
  if (found.length === 0) return

  const gone = new Set((await read($, cleared)).map(linkKey))
  const fresh = isReplay ? found.filter(one => !gone.has(linkKey(one.url))) : found
  await update($, links, list => unique([...list, ...fresh]).slice(-MAX_LINKS), {
    lasts: 'transcript',
  })
  if (!isReplay) {
    const back = new Set(found.map(one => linkKey(one.url)))
    if ([...gone].some(key => back.has(key))) {
      await update($, cleared, list => list.filter(url => !back.has(linkKey(url))), {
        lasts: 'transcript',
      })
    }
  }
}

// The name Claude Code itself gives the session, as `/resume` lists it: the one
// set with /rename (`custom-title`), else its own (`ai-title`). Read from the
// transcript, from where the last read stopped, a little before to catch a line
// cut at the edge.
const OVERLAP = 4096
const CHUNK = 1 << 20
const seen = { path: '', scanned: 0, custom: '', ai: '', isBusy: false }

async function refreshName($: Pick<CoreEngineInterface, 'state' | 'session' | 'fs'>): Promise<void> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) return
  if (seen.path !== transcriptPath) Object.assign(seen, { path: transcriptPath, scanned: 0, custom: '', ai: '' })

  if (seen.isBusy) return
  seen.isBusy = true
  try {
    const { size } = await $.fs.stat(transcriptPath)
    if (size < seen.scanned) Object.assign(seen, { scanned: 0, custom: '', ai: '' })
    // A read gives at most 4 MiB: go through what is new a part at a time.
    while (seen.scanned < size) {
      const from = Math.max(0, seen.scanned - OVERLAP)
      const length = Math.min(CHUNK, size - from)
      const text = await $.fs.read(transcriptPath, { offset: from, length })
      seen.scanned = from + length
      for (const line of String(text).split('\n')) {
        if (!line.includes('-title"')) continue
        let entry: { type?: unknown; customTitle?: unknown; aiTitle?: unknown }
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') seen.custom = entry.customTitle
        if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') seen.ai = entry.aiTitle
      }
    }
  } finally {
    seen.isBusy = false
  }

  const name = oneLine(seen.custom || seen.ai, TITLE_MAX)
  if (name === '') return
  await update(
    $,
    title,
    now => (now.text === name && !now.isGuess ? now : { text: name, isGuess: false }),
    { lasts: 'transcript' },
  )
}

async function refreshContext($: Pick<CoreEngineInterface, 'state' | 'session'>): Promise<void> {
  const usage = await $.session.usage()
  const fill: ContextFill = {
    percent: usage.context.percent,
    tokens: usage.context.tokens,
    window: usage.context.window,
  }
  await update($, context, now =>
    now.percent === fill.percent && now.tokens === fill.tokens && now.window === fill.window
      ? now
      : fill,
  )
}

function bar(percent: number, cells: number): string {
  const full = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells)

  return '▰'.repeat(full) + '▱'.repeat(cells - full)
}

function fillColor(percent: number): 'red' | 'yellow' | undefined {
  return percent >= 85 ? 'red' : percent >= 65 ? 'yellow' : undefined
}

async function addPin(
  $: Pick<CoreEngineInterface, 'state' | 'clock'>,
  text: string,
  by: Pin['by'],
): Promise<Pin> {
  const at = await $.clock.now()
  const one: Pin = { id: `${at}-${Math.floor(Math.random() * 1e6)}`, text, by, at }
  await update($, pins, list => [...list, one], { lasts: 'transcript' })

  return one
}

// Words into lines of at most `width`; a word longer than a line is broken.
function wrap(text: string, width: number): string[] {
  const room = Math.max(1, width)
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word
    while (rest.length > room) {
      if (line !== '') {
        lines.push(line)
        line = ''
      }
      // Past a slash or a dash when one is in the second half of the line.
      const soft = Math.max(rest.lastIndexOf('/', room - 1), rest.lastIndexOf('-', room - 1)) + 1
      const at = soft > room / 2 ? soft : room
      lines.push(rest.slice(0, at))
      rest = rest.slice(at)
    }
    if (line === '') line = rest
    else if (line.length + 1 + rest.length <= room) line = `${line} ${rest}`
    else {
      lines.push(line)
      line = rest
    }
  }
  if (line !== '' || lines.length === 0) lines.push(line)

  return lines
}

const PIN_HELP =
  '/pins: list · add <text> · rm N · mv N M · edit N <text> · short [N]: Claude shortens pin N, or every long one'
// A pin past this many characters is long: `short` with no number shortens those.
const LONG_PIN = 60

async function shorten(
  $: Pick<CoreEngineInterface, 'model'>,
  text: string,
  what = 'a note pinned in a chat',
): Promise<string | undefined> {
  const reply = await $.model.complete({
    model: 'haiku',
    maxTokens: 200,
    system:
      `You shorten ${what}. Keep its meaning, names, numbers and links; ` +
      'write it in the language it is in; drop filler. Answer with the shortened note alone, one line.',
    prompt: text,
  })
  if (!reply.isAnswered) return undefined
  const short = oneLine(reply.text.replace(/^["'«]|["'»]$/g, ''), 300)

  return short === '' || short.length >= text.length ? undefined : short
}

// What `/pins` and the pin words of `/chat-pins` do.
async function pinCommand(
  $: Pick<CoreEngineInterface, 'state' | 'clock' | 'model'>,
  arg: string,
): Promise<string> {
  const all = await read($, pins)
  const numbered = (list: Pin[]) => list.map((one, i) => `${i + 1}. ${one.text}`).join('\n')
  const at = (n: string | undefined) => all[Number(n) - 1]
  const none = (n: string | undefined) => `No pin ${n}: there are ${all.length}.`
  const save = (list: Pin[]) => update($, pins, () => list, { lasts: 'transcript' })

  if (arg === '' || arg === 'list') return all.length === 0 ? `No pins yet.\n${PIN_HELP}` : `${numbered(all)}\n${PIN_HELP}`

  const adding = /^(?:add|pin)\s+(.+)$/s.exec(arg)
  if (adding) {
    const text = oneLine(adding[1] ?? '', 300)
    await addPin($, text, 'user')

    return `Pinned: ${text}`
  }
  const removing = /^(?:rm|del|remove|unpin)\s+(\d+)$/.exec(arg)
  if (removing) {
    const one = at(removing[1])
    if (!one) return none(removing[1])
    await save(all.filter(p => p.id !== one.id))

    return `Unpinned: ${one.text}`
  }
  const moving = /^(?:mv|move)\s+(\d+)\s+(\d+)$/.exec(arg)
  if (moving) {
    const one = at(moving[1])
    if (!one) return none(moving[1])
    const to = Math.min(Math.max(1, Number(moving[2])), all.length)
    const rest = all.filter(p => p.id !== one.id)
    rest.splice(to - 1, 0, one)
    await save(rest)

    return numbered(rest)
  }
  const editing = /^edit\s+(\d+)\s+(.+)$/s.exec(arg)
  if (editing) {
    const one = at(editing[1])
    if (!one) return none(editing[1])
    const text = oneLine(editing[2] ?? '', 300)
    await save(all.map(p => (p.id === one.id ? { ...p, text } : p)))

    return `Pin ${editing[1]}: ${text}`
  }
  const shortening = /^(?:short|shorten)(?:\s+(\d+))?$/.exec(arg)
  if (shortening) {
    const asked = shortening[1]
    if (asked !== undefined && !at(asked)) return none(asked)
    const chosen = asked !== undefined ? [at(asked)!] : all.filter(one => one.text.length > LONG_PIN)
    if (chosen.length === 0) return `No pin is longer than ${LONG_PIN} characters.`
    const shorter = new Map<string, string>()
    for (const one of chosen) {
      const short = await shorten($, one.text)
      if (short !== undefined) shorter.set(one.id, short)
    }
    if (shorter.size === 0) return 'Claude found nothing to cut.'
    // Read again: the list may have changed while Claude wrote.
    await update($, pins, list => list.map(p => (shorter.has(p.id) ? { ...p, text: shorter.get(p.id)! } : p)), {
      lasts: 'transcript',
    })

    return numbered(await read($, pins))
  }

  return PIN_HELP
}


const TODO_HELP =
  '/todos: list · add <text> · rm N · mv N M · edit N <text> · start N · done N · undo N · ' +
  'short [N]: Claude shortens todo N, or every long one, in the pane only · full [N]: show it whole again'
const TODO_ORDER: Record<TodoStatus, number> = { completed: 0, in_progress: 1, pending: 2 }

// The todos in the pane's order, as they go: done, under way, next. Numbers
// are these.
function inPaneOrder(list: Todo[]): Todo[] {
  return [...list].sort((a, b) => TODO_ORDER[a.status] - TODO_ORDER[b.status])
}

// What the pane shows of a todo, before any shortening.
function todoText(one: Todo): string {
  return one.status === 'in_progress' ? (one.active ?? one.text) : one.text
}

// What `/todos` does, and the model's `manage` tool on todos. Claude's own
// todo tools write the list again whole: a change made here lasts until then,
// but a shortening stays while the step keeps its words.
async function todoCommand(
  $: Pick<CoreEngineInterface, 'state' | 'clock' | 'model'>,
  arg: string,
): Promise<string> {
  const all = inPaneOrder(await read($, todos))
  const shorts = await read($, todoShorts)
  const shown = (one: Todo, now = shorts) => now[todoText(one)] ?? todoText(one)
  const numbered = (list: Todo[], now = shorts) =>
    list.map((one, i) => `${i + 1}. ${MARK[one.status]} ${shown(one, now)}`).join('\n')
  const at = (n: string | undefined) => all[Number(n) - 1]
  const none = (n: string | undefined) => `No todo ${n}: there are ${all.length}.`
  const save = async (list: Todo[]) => {
    await update($, todos, () => list, { lasts: 'transcript' })

    return numbered(inPaneOrder(list))
  }

  if (arg === '' || arg === 'list') return all.length === 0 ? `No todos yet.\n${TODO_HELP}` : `${numbered(all)}\n${TODO_HELP}`

  const adding = /^add\s+(.+)$/s.exec(arg)
  if (adding) {
    const id = `own-${(await $.clock.now()).toString(36)}-${all.length}`

    return save([...all, { id, text: oneLine(adding[1] ?? '', 300), status: 'pending' }])
  }
  const removing = /^(?:rm|del|remove)\s+(\d+)$/.exec(arg)
  if (removing) {
    const one = at(removing[1])
    if (!one) return none(removing[1])

    return save(all.filter(t => t.id !== one.id))
  }
  const moving = /^(?:mv|move)\s+(\d+)\s+(\d+)$/.exec(arg)
  if (moving) {
    const one = at(moving[1])
    if (!one) return none(moving[1])
    const to = Math.min(Math.max(1, Number(moving[2])), all.length)
    const rest = all.filter(t => t.id !== one.id)
    // It takes the place, and so the state, of the todo it lands on: under
    // way, next or done.
    rest.splice(to - 1, 0, { ...one, status: all[to - 1]!.status })

    return save(rest)
  }
  const editing = /^edit\s+(\d+)\s+(.+)$/s.exec(arg)
  if (editing) {
    const one = at(editing[1])
    if (!one) return none(editing[1])
    const text = oneLine(editing[2] ?? '', 300)

    return save(all.map(t => (t.id === one.id ? { ...t, text, active: undefined } : t)))
  }
  const marking = /^(start|done|undo)\s+(\d+)$/.exec(arg)
  if (marking) {
    const one = at(marking[2])
    if (!one) return none(marking[2])
    const status: TodoStatus = marking[1] === 'start' ? 'in_progress' : marking[1] === 'done' ? 'completed' : 'pending'

    return save(all.map(t => (t.id === one.id ? { ...t, status } : t)))
  }
  const shortening = /^(?:short|shorten)(?:\s+(\d+))?$/.exec(arg)
  if (shortening) {
    const asked = shortening[1]
    if (asked !== undefined && !at(asked)) return none(asked)
    const chosen =
      asked !== undefined
        ? [at(asked)!]
        : all.filter(one => todoText(one).length > LONG_PIN && shorts[todoText(one)] === undefined)
    if (chosen.length === 0) return `No todo is longer than ${LONG_PIN} characters.`
    const shorter: Record<string, string> = {}
    for (const one of chosen) {
      const short = await shorten($, todoText(one), 'a step of a todo list, as a short imperative')
      if (short !== undefined) shorter[todoText(one)] = short
    }
    if (Object.keys(shorter).length === 0) return 'Claude found nothing to cut.'
    const now = { ...(await read($, todoShorts)), ...shorter }
    await update($, todoShorts, () => now, { lasts: 'transcript' })

    return `${numbered(all, now)}\nShortened in the pane only: Claude keeps the full steps.`
  }
  const full = /^(?:full|unshort)(?:\s+(\d+))?$/.exec(arg)
  if (full) {
    const asked = full[1]
    if (asked !== undefined && !at(asked)) return none(asked)
    const keys = asked !== undefined ? [todoText(at(asked)!)] : Object.keys(shorts)
    const now = Object.fromEntries(Object.entries(shorts).filter(([key]) => !keys.includes(key)))
    await update($, todoShorts, () => now, { lasts: 'transcript' })

    return numbered(all, now)
  }

  return TODO_HELP
}

const LINKS_HELP = '/links: newest first · hosts: grouped by host · open N: open link N'

function hostOf(url: string): string {
  const host = /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1] ?? url

  return host.toLowerCase().replace(/^www\./, '')
}

// What `/links` and the link words of `/chat-pins` do. Numbers are the pane's.
async function linksCommand(
  $: Pick<CoreEngineInterface, 'state' | 'session' | 'process'>,
  arg: string,
): Promise<string> {
  const all = [...(await read($, links))].reverse()
  const opening = /^open\s+(\d+)$/.exec(arg)
  if (opening) {
    const one = all[Number(opening[1]) - 1]
    if (!one) return `No link ${opening[1]}: there are ${all.length}.`
    const { platform } = await $.session.info()
    // The system's opener, given the one link: nothing else is run.
    let ran
    if (platform === 'macos') ran = await $.process.run(['open', one.url])
    else if (platform === 'windows') ran = await $.process.run(['explorer.exe', one.url])
    else ran = await $.process.run(['xdg-open', one.url])

    return ran.exitCode === 0 ? `Opened ${one.url}` : `Could not open ${one.url}`
  }
  if (all.length === 0) return 'No links yet.'
  const width = String(all.length).length
  const line = (one: PinnedLink, n: number) => `${String(n).padStart(width)}. ${one.url}`
  if (arg === 'hosts' || arg === 'host') {
    const groups = new Map<string, { one: PinnedLink; n: number }[]>()
    all.forEach((one, i) => {
      const host = hostOf(one.url)
      groups.set(host, [...(groups.get(host) ?? []), { one, n: i + 1 }])
    })
    // Hosts with most links first; a tie keeps the newest link's host first.
    const ordered = [...groups].sort((a, b) => b[1].length - a[1].length)

    return [
      `${all.length} links on ${groups.size} hosts`,
      ...ordered.map(([host, list]) => [`\n${host} (${list.length})`, ...list.map(({ one, n }) => `  ${line(one, n)}`)].join('\n')),
    ].join('\n')
  }
  if (arg !== '') return LINKS_HELP

  return [`${all.length} links, newest first`, ...all.map((one, i) => line(one, i + 1))].join('\n')
}


// Finds the plan file and reads it again when it changed on disk.
async function refreshPlan($: Pick<CoreEngineInterface, 'state' | 'fs' | 'session'>): Promise<void> {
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
    let stat
    try {
      stat = await $.fs.stat(path)
    } catch {
      continue
    }
    if (stat.kind !== 'file') continue
    if (now.path === path && now.mtimeMs === stat.mtimeMs) return

    const text = await $.fs.read(path)
    const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    await update($, plan, () => ({ path, name, mtimeMs: stat.mtimeMs, items: parsePlan(text) }))

    return
  }
  if (now.path !== null) await update($, plan, () => ({ path: null, name: '', mtimeMs: 0, items: [] }))
}

// A prompt the person typed: not a compaction summary, a command echo or a notice.
const NOT_PROMPTS = [
  /^This session is being continued from a previous conversation/,
  /^<(command-|local-command-|system-reminder|bash-|task-notification)/,
  /^\[Request interrupted/,
  /^Caveat: /,
]
const isPrompt = (text: string): boolean => {
  const trimmed = text.trim()
  return trimmed !== '' && !NOT_PROMPTS.some(pattern => pattern.test(trimmed))
}

// One argument of a tool the mod registered, as the model gave it.
function field(input: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(input, key)?.value
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'chat-pins',
      description:
        'Pane with the chat title, context fill, pins, links, todos, plan and reminders. pin <text> / unpin N; open N: open link N; links: every link; clear: unpin links; done: drop reminders that rang; plan <path|auto|off>',
      argumentHint: '[pin <text>|unpin N|open N|links|clear|done|plan <path|auto|off>]',
    })
    await $.command.register({
      name: 'links',
      description: 'Every link of this chat, newest first as in the pane; hosts: grouped by host; open N: open link N',
      argumentHint: '[hosts|open N]',
    })
    await $.command.register({
      name: 'todos',
      description:
        'The todo list in the pane: list, add <text>, rm N, mv N M, edit N <text>, start N, done N, undo N, short [N] (pane only), full [N]',
      argumentHint: '[add <text>|rm N|mv N M|edit N <text>|start N|done N|undo N|short [N]|full [N]]',
    })
    await $.tool.register({
      name: MANAGE_TOOL,
      title: 'Manage pins and todos',
      isDeferred: false,
      description:
        'Changes the pins or the todo list in the chat-pins pane, as the /pins and /todos commands do. ' +
        'list: "pins" or "todos". command: list · add <text> · rm N · mv N M · edit N <text> · short [N]; ' +
        'for todos also start N · done N · undo N · full [N] (short on todos changes the pane only). ' +
        'N is the number "list" shows. Answers with the list as it is after the change.',
      whenToUse:
        'The person asks to remove, move, reword or shorten a pin or a todo in the pane, or to mark a todo; ' +
        'or a pin made earlier no longer holds.',
      inputSchema: {
        type: 'object',
        properties: {
          list: { type: 'string', enum: ['pins', 'todos'] },
          command: { type: 'string', description: 'As after /pins or /todos, e.g. "rm 2" or "edit 1 Repo is public".' },
        },
        required: ['list', 'command'],
      },
    })
    await $.command.register({
      name: 'pins',
      description: 'The pins of this chat: list, add <text>, rm N, mv N M, edit N <text>, short [N] (Claude shortens)',
      argumentHint: '[add <text>|rm N|mv N M|edit N <text>|short [N]]',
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
    await $.tool.register({
      name: PIN_TOOL,
      title: 'Pin',
      isDeferred: false,
      description:
        'Pins a short line to the top of the chat-pins pane: a decision, an agreement or a fact ' +
        'the person wants kept in sight in this chat. It survives compaction. ' +
        'Write one line, in the language of the chat, as the decision itself ("Repo is public").',
      whenToUse:
        'The person asks to pin or keep something in sight ("закрепи", "запиши как решение", "pin this").',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The line to pin, short.' } },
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
      await pin($, found, true)

      const first = past.find(one => one.role === 'user' && isPrompt(one.text ?? ''))
      if (first) {
        // A guess already made from a real prompt stays: after a compaction the
        // first prompt left in the history is a later one.
        await update(
          $,
          title,
          now =>
            now.isGuess && !isPrompt(now.text)
              ? { text: oneLine(first.text ?? '', TITLE_MAX), isGuess: true }
              : now,
          { lasts: 'transcript' },
        )
      }
    }

    await refreshPlan($).catch(() => undefined)
    $.clock.every(5_000, () => refreshPlan($).catch(() => undefined))
    await refreshContext($).catch(() => undefined)
    await refreshName($).catch(() => undefined)
    $.clock.every(15_000, async () => {
      await refreshContext($).catch(() => undefined)
      await refreshName($).catch(() => undefined)
    })

    // Due reminders ring at start; the rest wait for their time.
    const now = await $.clock.now()
    const list = await saveReminders($, all => all)
    const due = list.filter(one => one.dueAt === undefined || one.dueAt <= now)
    if (due.length > 0) {
      void $.audio.play({ base64: chimeBase64(), mime: 'audio/wav' }).catch(() => undefined)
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
      void $.audio.play({ base64: chimeBase64(), mime: 'audio/wav' }).catch(() => undefined)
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
    const input = { text: field(e, 'text'), at: field(e, 'at') }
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

  on('tool.run', { tool: /^mcp__chat-pins__pin$/ }, async ($, e) => {
    const input = { text: field(e, 'text') }
    const text = typeof input.text === 'string' ? oneLine(input.text, 300) : ''
    if (text === '') return { deny: 'text is empty' }

    await addPin($, text, 'claude')
    const count = (await read($, pins)).length

    return { result: `Pinned. ${count} pinned in this chat.` }
  })

  // The context fill after each answer of the main conversation.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await refreshContext($).catch(() => undefined)
      await refreshName($).catch(() => undefined)
    }

    return done
  })

  on('tool.run', { tool: /^mcp__chat-pins__todos$/ }, async ($, e) => {
    const input = { todos: field(e, 'todos') }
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
    if (/^open\s/.test(arg)) return { text: await linksCommand($, arg) }
    if (/^(?:pin|unpin)\s/.test(arg)) return { text: await pinCommand($, arg) }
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
    if (arg === 'links') return { text: await linksCommand($, '') }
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

  on('command.run', { command: 'links' }, async ($, e) => ({ text: await linksCommand($, e.args.trim()) }))

  on('command.run', { command: 'pins' }, async ($, e) => ({ text: await pinCommand($, e.args.trim()) }))

  on('command.run', { command: 'todos' }, async ($, e) => ({ text: await todoCommand($, e.args.trim()) }))

  on('tool.run', { tool: /^mcp__chat-pins__manage$/ }, async ($, e) => {
    const list = field(e, 'list')
    const command = field(e, 'command')
    if (typeof command !== 'string') return { deny: 'command must be text, as after /pins or /todos' }
    if (list === 'pins') return { result: await pinCommand($, command.trim()) }
    if (list === 'todos') return { result: await todoCommand($, command.trim()) }

    return { deny: 'list must be "pins" or "todos"' }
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
    if (named) await update($, title, () => ({ text: named, isGuess: false }), { lasts: 'transcript' })

    return next(e)
  })

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const named = e.session_title?.trim()
    if (named) {
      await update($, title, () => ({ text: named, isGuess: false }), { lasts: 'transcript' })
    } else if (isPrompt(e.prompt)) {
      await update(
        $,
        title,
        now => (!isPrompt(now.text) ? { text: oneLine(e.prompt, TITLE_MAX), isGuess: true } : now),
        { lasts: 'transcript' },
      )
    }

    return next(e)
  })

  // Compaction of the main conversation.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const label = e.trigger === 'precompute' ? 'compacting in the background…' : 'compacting…'
    await update($, compaction, now => ({ ...now, isRunning: true, trigger: e.trigger }))
    $.ui.status(`⟳ ${label}`)
    const pinned = await read($, pins)
    const keep =
      pinned.length === 0
        ? e.instructions
        : [
            e.instructions,
            'The person pinned these in this chat; keep each one, word for word, in the summary:',
            ...pinned.map(one => `- ${one.text}`),
          ]
            .filter(Boolean)
            .join('\n')
    try {
      return await next(keep === undefined ? e : { ...e, instructions: keep })
    } finally {
      const at = await $.clock.now()
      await update($, compaction, now => ({ ...now, isRunning: false, finishedAt: at }))
      $.ui.status(undefined)
      await refreshContext($).catch(() => undefined)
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
    const fill = await read($, context)
    if (name.text === '' && !job.isRunning && list.length === 0) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const done = list.filter(one => one.status === 'completed').length
    const current = list.find(one => one.status === 'in_progress')

    return (
      <Box>
        <Text wrap="truncate">
          <Text bold>{name.text === '' ? 'Untitled chat' : name.text}</Text>
          {job.isRunning && <Text color="yellow">{'  ⟳ compacting…'}</Text>}
          {!job.isRunning && fill.percent !== undefined && (
            <Text color={fillColor(fill.percent)} dimColor={fillColor(fill.percent) === undefined}>
              {`  context ${fill.percent}%`}
            </Text>
          )}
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
    const { Box, Text, Link } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns ?? e.viewport?.columns ?? 40)
    const height = Math.max(6, e.props.scroll?.bodyRows ?? (e.viewport?.rows ?? 24) - 4)
    const isWide = width >= WIDE
    const name = await read($, title)
    const job = await read($, compaction)
    const list = await read($, todos)
    const shorts = await read($, todoShorts)
    const pinnedLinks = await read($, links)
    const notes = await read($, reminders)
    const planned = await read($, plan)
    const pinned = await read($, pins)
    const fill = await read($, context)

    // The head: the status, its bar as long as the room it gets allows.
    const statusIn = (room: number): string => {
      if (job.isRunning) return job.trigger === 'precompute' ? '⟳ compacting in the background…' : '⟳ compacting…'
      const done = job.finishedAt !== undefined ? `compacted ${clock(job.finishedAt)}` : ''
      if (fill.percent === undefined) return done
      const words = `${done === '' ? '' : `${done}  `}context  ${fill.percent}%`
      const cells = Math.max(0, Math.min(10, room - words.length))

      return cells < 3
        ? `${done === '' ? '' : `${done}  `}context ${fill.percent}%`
        : `${done === '' ? '' : `${done}  `}context ${bar(fill.percent, cells)} ${fill.percent}%`
    }
    const statusColor = job.isRunning
      ? 'yellow'
      : fill.percent !== undefined
        ? fillColor(fill.percent)
        : undefined
    // `under`: the width of the last column, the status set flush over it;
    // absent, the status sits on the right of one column.
    const headOver = (under?: number, gap = 2) => {
      const status = statusIn(under ?? 40)

      return (
        <Box flexDirection="row" columnGap={gap}>
          <Box flexGrow={1} flexShrink={1}>
            <Text bold wrap="truncate-end">
              {name.text === '' ? 'Untitled chat' : name.text}
            </Text>
          </Box>
          {(status !== '' || under !== undefined) && (
            <Box flexShrink={0} width={under}>
              <Text wrap="truncate-end" color={statusColor} dimColor={statusColor === undefined}>
                {status}
              </Text>
            </Box>
          )}
        </Box>
      )
    }

    // Each section: a header and its rows, most important first. A column
    // gives every section its header and one row, then the rest in order.
    // `height`: the lines a row takes at a width (one if absent); `draw` gets
    // the lines it may take when fewer.
    // `isFiller`: shown only in lines no other row wants, never cut, and not
    // counted in "+N more" (done todos).
    type Row = {
      key: string
      draw: (columns: number, lines?: number) => unknown
      height?: (columns: number) => number
      isFiller?: boolean
    }
    // `isKept`: the header stays when there are no rows (Todos all done).
    type Section = { header: string; rows: Row[]; empty?: string; isKept?: boolean }

    // A row shown whole, on as many lines as its text takes, under its mark;
    // given fewer lines, it ends its last one with "…".
    const wrapped = (
      key: string,
      mark: string,
      text: string,
      look: { color?: string; dimColor?: boolean } = {},
    ): Row => ({
      key,
      height: (columns: number) => wrap(text, columns - mark.length).length,
      draw: (columns: number, lines?: number) => {
        const room = columns - mark.length
        const all = wrap(text, room)
        const shown = all.slice(0, lines ?? all.length)
        if (shown.length < all.length) {
          const end = shown.length - 1
          const line = shown[end] ?? ''
          shown[end] = line.length < room ? `${line}…` : `${line.slice(0, room - 1)}…`
        }

        return (
          <Box flexDirection="column">
            {shown.map((line, n) => (
              <Text wrap="truncate-end" {...look}>
                <Text dimColor>{n === 0 ? mark : ' '.repeat(mark.length)}</Text>
                {line}
              </Text>
            ))}
          </Box>
        )
      },
    })

    // A pin is shown whole, on as many lines as it takes, under its number.
    const pinRows: Row[] = pinned.map((one, i) => wrapped(one.id, `${String(i + 1).padStart(2)} `, one.text))
    const linkRows: Row[] = [...pinnedLinks].reverse().map((one, i) => ({
      key: one.url,
      draw: (columns: number) => {
        const mark = `${String(i + 1).padStart(2)} ${one.from === 'user' ? '›' : '‹'} `
        const room = columns - mark.length
        // Cut, it drops its scheme too, so no terminal takes the part for a URL.
        const label = one.url.length <= room ? one.url : cut(one.url.replace(/^https?:\/\/(www\.)?/, ''), room)

        // A cut address is no link: a click would open the whole URL from a part
        // of it. It is opened with `/links open N`.
        return (
          <Box>
            <Text dimColor>{mark}</Text>
            {label === one.url ? <Link href={one.url} label={label} /> : <Text>{label}</Text>}
          </Box>
        )
      },
    }))
    const done = list.filter(one => one.status === 'completed').length
    const todoRows: Row[] =
      list.length > 0 && done === list.length
        ? []
        : inPaneOrder(list)
            // Whole, as pins are, as they go: done, under way, next. The done
            // ones only in lines left over, the latest nearest the one under way.
            .map(one => ({
              ...wrapped(
                `todo-${one.id}`,
                `${MARK[one.status]} `,
                shorts[todoText(one)] ?? todoText(one),
                one.status === 'completed'
                  ? { dimColor: true }
                  : one.status === 'in_progress'
                    ? { color: 'cyan' }
                    : {},
              ),
              isFiller: one.status === 'completed',
            }))
    const planDone = planned.items.filter(one => one.status === 'completed').length
    const planOpen = [
      ...planned.items.filter(one => one.status === 'in_progress'),
      ...planned.items.filter(one => one.status === 'pending'),
    ]
    const planRows: Row[] = planOpen.map((one, i) => ({
      key: `plan-${i}`,
      draw: () => (
        <Text wrap="truncate-end" color={one.status === 'in_progress' ? 'cyan' : undefined}>
          {MARK[one.status]} {one.text}
          {one.section ? <Text dimColor>{`  ${one.section}`}</Text> : ''}
        </Text>
      ),
    }))
    const noteRows: Row[] = notes.map(one => ({
      key: `note-${one.id}`,
      draw: () => (
        <Text
          wrap="truncate-end"
          color={one.firedAt !== undefined ? 'yellow' : undefined}
          dimColor={one.firedAt === undefined}
        >
          {one.firedAt !== undefined ? '🔔 ' : '⏰ '}
          {one.text}
          {one.dueAt !== undefined && one.firedAt === undefined ? ` (${when(one.dueAt)})` : ''}
        </Text>
      ),
    }))

    const sections = {
      pins: { header: 'Pinned · /pins', rows: pinRows } as Section,
      links: {
        header: `Links ${pinnedLinks.length > 0 ? `${pinnedLinks.length} · /links open N` : ''}`,
        rows: linkRows,
        empty: 'none yet',
      } as Section,
      notes: { header: 'Reminders', rows: noteRows } as Section,
      todos: {
        header:
          list.length === 0 ? 'Todos' : done === list.length ? `Todos ${done}/${list.length} ✓ all done` : `Todos ${done}/${list.length}`,
        rows: todoRows,
        empty: list.length === 0 ? 'none yet' : undefined,
        isKept: true,
      } as Section,
      plan: {
        header: `Plan ${planned.items.length > 0 ? `${planDone}/${planned.items.length} ` : ''}· ${planned.name}`,
        rows: planRows,
        empty: planned.items.length === 0 ? 'no checkboxes in it' : 'all done ✓',
      } as Section,
    }

    function column(parts: Section[], rows: number, columns: number) {
      const shown = parts.filter(
        part => part.rows.length > 0 || part.empty !== undefined || part.isKept === true,
      )
      // Every section first gets its header and one row.
      const take = shown.map(() => 0)
      let left = rows - shown.length
      shown.forEach((part, i) => {
        if (left > 0 && (part.rows.length > 0 || part.empty)) {
          take[i] = 1
          left -= 1
        }
      })
      // Then the rest, in order, counted in lines: first the rows that count,
      // then, in what is left, the fillers.
      const lines = (row: Row) => Math.max(1, row.height?.(columns) ?? 1)
      const give = (pick: (row: Row) => boolean) =>
        shown.forEach((part, i) => {
          const want = part.rows.filter(pick).reduce((sum, row) => sum + lines(row), 0)
          const extra = Math.min(want - (take[i] ?? 0), left)
          if (extra <= 0) return
          take[i] = (take[i] ?? 0) + extra
          left -= extra
        })
      give(row => row.isFiller !== true)
      give(() => true)

      // Rows in order while they fit; one that does not is cut at its last line.
      // While rows that count are left, the last line is kept for "+N more".
      // Fillers stand where they are in the list (done todos above the one
      // under way) but get only the lines left: those nearest the rows that
      // count first, so the oldest go out of sight first.
      const lay = (part: Section, budget: number) => {
        const rows = part.rows.filter(row => row.isFiller !== true)
        const out: { row: Row; lines?: number }[] = []
        let used = 0
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]!
          const room = budget - used - (i < rows.length - 1 ? 1 : 0)
          if (room <= 0) break
          const need = lines(row)
          if (need <= room) {
            out.push({ row })
            used += need
          } else {
            out.push({ row, lines: room })
            used += room
            break
          }
        }
        let left = budget - used - (out.length < rows.length ? 1 : 0)
        const first = part.rows.findIndex(row => row.isFiller !== true)
        const before = first === -1 ? part.rows : part.rows.slice(0, first)
        const after = first === -1 ? [] : part.rows.slice(first).filter(row => row.isFiller === true)
        const above: { row: Row; lines?: number }[] = []
        for (const row of [...before].reverse()) {
          if (lines(row) > left) break
          above.unshift({ row })
          left -= lines(row)
        }
        const below: { row: Row; lines?: number }[] = []
        for (const row of after) {
          if (lines(row) > left) break
          below.push({ row })
          left -= lines(row)
        }

        return [...above, ...out, ...below]
      }

      return (
        <Box flexDirection="column" width={columns}>
          {shown.map((part, i) => {
            const count = take[i] ?? 0
            const visible = lay(part, count)
            const seen = new Set(visible.map(one => one.row.key))
            const hidden = part.rows.filter(row => row.isFiller !== true && !seen.has(row.key)).length

            return (
              <Box flexDirection="column">
                <Text bold wrap="truncate-end">
                  {part.header}
                </Text>
                {part.rows.length === 0 && part.empty && count > 0 && (
                  <Text dimColor>{part.empty}</Text>
                )}
                {visible.map(one => one.row.draw(columns, one.lines) as never)}
                {hidden > 0 && count > 0 && <Text dimColor>{`+${hidden} more`}</Text>}
              </Box>
            )
          })}
        </Box>
      )
    }

    const work = [sections.notes, sections.todos, ...(planned.path !== null ? [sections.plan] : [])]
    const body = height - 1

    if (isWide) {
      const gap = 3
      const hasPins = pinned.length > 0
      const parts = hasPins ? 3 : 2
      const share = Math.floor((width - gap * (parts - 1)) / parts)
      const last = width - share * (parts - 1) - gap * (parts - 1)

      return (
        <Box flexDirection="column">
          {headOver(last, gap)}
          <Box flexDirection="row" columnGap={gap}>
            {hasPins && column([sections.pins], body, share)}
            {column([sections.links], body, share)}
            {column(work, body, last)}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {headOver()}
        {column([...(pinned.length > 0 ? [sections.pins] : []), sections.links, ...work], body, width)}
      </Box>
    )
  })
}
