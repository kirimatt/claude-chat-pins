import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'chat-pins',
  component: 'Pane',
  requestId: 'chat-pins',
  surface: 'terminal',
  props: {
    title: 'Чат',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const NOW = Date.parse('2026-12-15T10:00:00Z')

// Each hook here stands for the engine beneath the mod.
let opened: string[] = []
let fillPercent = 73
let played: { base64?: string; mime?: string }[] = []
const files = new Map<string, { text: string; mtimeMs: number }>()
let history: { role: 'user' | 'assistant'; text: string; toolUses: [] }[] = []

function engine(on: any, past: typeof history = []) {
  history = past
  opened = []
  fillPercent = 73
  files.clear()
  const store = new Map<string, unknown>()
  on('store.get', (_: unknown, e: { key: string }) => ({ value: store.get(e.key) }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'chat-pins' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__chat-pins__remind' } }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  played = []
  on('audio.play', (_: unknown, e: { clip: { base64?: string; mime?: string } }) => {
    played.push(e.clip)

    return { value: undefined }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.messages', () => ({ value: history }))
  on('tool.list', () => ({ value: [] }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 146_000, window: 200_000, percent: fillPercent }, rateLimits: [] },
  }))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    const file = files.get(e.path)
    if (!file) throw new Error(`ENOENT: ${e.path}`)

    return { value: { kind: 'file', size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', (_: unknown, e: { path: string; offset?: number; length?: number }) => {
    const file = files.get(e.path)
    if (!file) throw new Error(`ENOENT: ${e.path}`)
    const from = e.offset ?? 0
    if ((e.length ?? file.text.length - from) > 4 * 1024 * 1024) throw new Error('read over 4 MiB')

    return { value: file.text.slice(from, e.length === undefined ? undefined : from + e.length) }
  })
  on('session.info', () => ({
    value: { transcriptPath: files.has('/t.jsonl') ? '/t.jsonl' : '', platform: 'macos' },
  }))
  on('process.run', (_: unknown, e: unknown) => {
    opened.push(JSON.stringify(e))

    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
}

test('the pane shows the todo list TodoWrite wrote', async ($, on) => {
  engine(on)
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Написать мод', status: 'completed', activeForm: 'Пишу мод' },
      { content: 'Проверить мод', status: 'in_progress', activeForm: 'Проверяю мод' },
      { content: 'Показать', status: 'pending', activeForm: 'Показываю' },
    ],
  })

  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /Todos/ }))?.text).toContain('1/3')
  expect((await ui.find({ type: 'Text', text: /Проверяю мод/ }))?.text).toContain('▶')
  expect((await ui.find({ type: 'Text', text: /Показать/ }))?.text).toContain('○')
  await ui.unmount()
})

test('a reminder the model saves is listed and rings at the next start', async ($, on) => {
  engine(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const saved = await $.tool.run({ tool: 'mcp__chat-pins__remind', text: 'позвонить маме' } as never)
  expect(saved.deny).toBeUndefined()

  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /позвонить маме/ }))?.text).toContain('⏰')
  await ui.unmount()

  // The next start finds it due: it rings and is marked as fired.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const again = await $.ui.mount(PANE)
  expect((await again.find({ type: 'Text', text: /позвонить маме/ }))?.text).toContain('🔔')
  // The chime is a WAV made in the mod: RIFF, 16-bit mono at 22050 Hz, 0.78 s.
  expect(played.length).toBe(1)
  const wav = atob(played[0]?.base64 ?? '')
  expect(played[0]?.mime).toBe('audio/wav')
  expect(wav.slice(0, 4) + wav.slice(8, 12)).toBe('RIFFWAVE')
  expect(wav.length).toBe(44 + Math.round(22_050 * 0.78) * 2)
  await again.unmount()
})

test('links are pinned at the top of the pane, newest first', async ($, on) => {
  engine(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const row = (uuid: string, door: 'prompt' | 'response', text: string) =>
    $.session.append({
      uuid,
      door,
      origin: door === 'prompt' ? { kind: 'user' } : { kind: 'model' },
      message: {
        type: door === 'prompt' ? 'user' : 'assistant',
        role: door === 'prompt' ? 'user' : 'assistant',
        content: [{ type: 'text', text }],
      },
    } as never)
  await row('1', 'prompt', 'глянь https://old.example.com/a, пожалуйста')
  await row('2', 'response', 'Вот: [док](https://new.example.com/b). И снова https://old.example.com/a.')

  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  const linksAt = texts.findIndex(text => /Links/.test(text))
  const todosAt = texts.findIndex(text => /Todos/.test(text))
  expect(linksAt).toBeGreaterThan(-1)
  expect(linksAt).toBeLessThan(todosAt)
  expect(texts[linksAt]).toContain('2')

  const hrefs = (await ui.findAll({ type: 'Link' })).map(one => one.props.href)
  expect(hrefs).toEqual(['https://old.example.com/a', 'https://new.example.com/b'])
  await ui.unmount()
})

test('each link once: one named again moves to the top, whatever its spelling', async ($, on) => {
  engine(on)
  on('command.run', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const say = (uuid: string, text: string) =>
    $.session.append({
      uuid,
      door: 'response',
      origin: { kind: 'model' },
      message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] },
    } as never)
  await say('1', 'https://github.com/Kirimatt/claude-chat-pins и https://a.example.com/x')
  await say('2', 'https://b.example.com/y')
  await say('3', 'снова https://github.com/kirimatt/claude-chat-pins/ и http://www.a.example.com/x')

  const run = async (args: string) => (await $.command.run({ command: 'links', args } as never)).text
  expect(await run('')).toBe(
    '3 links, newest first\n1. http://www.a.example.com/x\n2. https://github.com/kirimatt/claude-chat-pins/\n3. https://b.example.com/y',
  )

  // A cleared link stays out on a reload, and comes back when named anew.
  await $.command.run({ command: 'chat-pins', args: 'clear' } as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await run('')).toBe('No links yet.')
  await say('4', 'https://B.example.com/y')
  expect(await run('')).toBe('1 links, newest first\n1. https://B.example.com/y')
})

test('a chat under way: its links are pinned and it is named after its first prompt', async ($, on) => {
  engine(on, [
    { role: 'user', text: 'посмотри нишу браузеров', toolUses: [] },
    { role: 'assistant', text: 'Sources: [a](https://brave.com/leo/) and https://ladybird.org/posts/alpha/.', toolUses: [] },
    { role: 'user', text: 'ок, доделывай https://github.com/x/y', toolUses: [] },
  ])

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /посмотри нишу/ }))?.text).toBe('посмотри нишу браузеров')
  const hrefs = (await ui.findAll({ type: 'Link' })).map(one => one.props.href)
  expect(hrefs).toEqual([
    'https://github.com/x/y',
    'https://ladybird.org/posts/alpha/',
    'https://brave.com/leo/',
  ])
  await ui.unmount()
})

test('after a compaction the title skips the summary and command echoes', async ($, on) => {
  engine(on, [
    { role: 'user', text: 'This session is being continued from a previous conversation that ran out of context.', toolUses: [] },
    { role: 'user', text: '<command-name>/chat-pins</command-name>', toolUses: [] },
    { role: 'user', text: 'сделай мод с пинами', toolUses: [] },
  ])

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect(await ui.find({ type: 'Text', text: /This session is being continued/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /сделай мод/ }))?.text).toBe('сделай мод с пинами')
  await ui.unmount()
})

test('a title guessed before a compaction outlives it', async ($, on) => {
  const past: typeof history = [{ role: 'user', text: 'посмотри нишу браузеров', toolUses: [] }]
  engine(on, past)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  past.splice(0, past.length,
    { role: 'user', text: 'This session is being continued from a previous conversation.', toolUses: [] },
    { role: 'user', text: 'я не вижу туду', toolUses: [] },
  )
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /посмотри нишу/ }))?.text).toBe('посмотри нишу браузеров')
  expect(await ui.find({ type: 'Text', text: /я не вижу туду/ })).toBeUndefined()
  await ui.unmount()
})

test('the title is the name Claude Code gives the session, /rename first', async ($, on) => {
  engine(on, [{ role: 'user', text: 'посмотри нишу браузеров', toolUses: [] }])
  const lines = [
    { type: 'user', message: { content: 'a line that says "type":"ai-title" in its text' } },
    { type: 'ai-title', aiTitle: 'Ниша своего браузера', sessionId: 's' },
  ]
  files.set('/t.jsonl', { text: lines.map(one => JSON.stringify(one)).join('\n') + '\n', mtimeMs: 1 })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  let ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /Ниша/ }))?.text).toBe('Ниша своего браузера')
  expect(await ui.find({ type: 'Text', text: /посмотри нишу/ })).toBeUndefined()
  await ui.unmount()

  const file = files.get('/t.jsonl')!
  file.text += JSON.stringify({ type: 'custom-title', customTitle: 'chat-pins mod', sessionId: 's' }) + '\n'
  file.text += JSON.stringify({ type: 'ai-title', aiTitle: 'Ниша и мод', sessionId: 's' }) + '\n'
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /chat-pins mod/ }))?.text).toBe('chat-pins mod')
  await ui.unmount()
})

test('the session name is found in a transcript too big for one read', async ($, on) => {
  engine(on, [{ role: 'user', text: 'посмотри нишу браузеров', toolUses: [] }])
  const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } })
  const lines = Array.from({ length: 3000 }, () => filler)
  lines.splice(1500, 0, JSON.stringify({ type: 'custom-title', customTitle: 'Renamed', sessionId: 's' }))
  lines.push(JSON.stringify({ type: 'ai-title', aiTitle: 'Ниша своего браузера и конкуренты', sessionId: 's' }))
  files.set('/t.jsonl', { text: lines.join('\n') + '\n', mtimeMs: 1 })
  files.set('/t.jsonl', { text: files.get('/t.jsonl')!.text.repeat(2), mtimeMs: 1 })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /Renamed/ }))?.text).toBe('Renamed')
  await ui.unmount()
})

test('a link cut to fit is plain text, opened by its number', async ($, on) => {
  const long = 'https://example.com/a/very/long/path/that/never/fits/in/a/narrow/pane/at/all'
  engine(on, [{ role: 'assistant', text: `see https://ex.io/a and ${long}`, toolUses: [] }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60 } })
  expect((await ui.findAll({ type: 'Link' })).map(one => one.props.href)).toEqual(['https://ex.io/a'])
  expect((await ui.find({ type: 'Text', text: /^example\.com\/a\/very.*…$/ }))).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^https:\/\/example\.com/ })).toBeUndefined()
  await ui.unmount()
})

test('cleared links stay unpinned after a reload', async ($, on) => {
  engine(on, [{ role: 'assistant', text: 'see https://example.com/one', toolUses: [] }])
  on('command.run', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'chat-pins', args: 'clear' } as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount(PANE)
  expect(await ui.findAll({ type: 'Link' })).toEqual([])
  await ui.unmount()
})

const BAND = {
  plugin: 'chat-pins',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false },
} as const

test('the row above the prompt shows the title only while the pane is not seen', async ($, on) => {
  engine(on, [{ role: 'user', text: 'посмотри нишу браузеров', toolUses: [] }])
  let isShown = true
  on('ui.panes', () => ({
    value: [{ id: 'chat-pins', title: 'Chat', isShown, isFocused: false, isPlaced: isShown }],
  }))
  // Beneath the mod the engine draws nothing of its own in the row.
  on('ui.render', ($: any, e: any) => $.ui.resolve(e).Box({}))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const seen = await $.ui.mount(BAND as never)
  expect(await seen.find({ type: 'Text', text: /посмотри нишу/ })).toBeUndefined()
  await seen.unmount()

  isShown = false
  const hidden = await $.ui.mount(BAND as never)
  expect((await hidden.find({ type: 'Text', text: /посмотри нишу/ }))?.text).toContain('посмотри нишу')
  await hidden.unmount()
})

test('without built-in todo tools the model writes the list through the mod', async ($, on) => {
  engine(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const saved = await $.tool.run({
    tool: 'mcp__chat-pins__todos',
    todos: [
      { content: 'Fix links', status: 'completed' },
      { content: 'Add todos', status: 'in_progress', activeForm: 'Adding todos' },
    ],
  } as never)
  expect(saved.deny).toBeUndefined()

  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /Todos/ }))?.text).toContain('1/2')
  expect((await ui.find({ type: 'Text', text: /Adding todos/ }))?.text).toContain('▶')
  await ui.unmount()
})

test('/chat-pins open N opens the link numbered N in the pane', async ($, on) => {
  engine(on, [
    { role: 'assistant', text: 'https://example.com/older', toolUses: [] },
    { role: 'assistant', text: 'https://example.com/newer', toolUses: [] },
  ])
  on('command.run', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: / 2 / }))?.text).toContain('2')
  await ui.unmount()

  const answer = await $.command.run({ command: 'chat-pins', args: 'open 2' } as never)
  expect(JSON.stringify(answer)).toContain('https://example.com/older')
  expect(opened.join()).toContain('https://example.com/older')
})

const PLAN_MD = `# Plan

## 1. Core
- [x] Login over HTTPS
- [~] Protobuf over TLS

## 2. Client
- [ ] Inventory screen
* [ ] Chat window

## 3. Later
✅ Shipped thing
- ⬜ Open thing

\`\`\`
- [ ] not a task, inside a code block
\`\`\`
`

test('a PLAN.md in the project root shows as the plan, with its sections', async ($, on) => {
  engine(on)
  files.set('/proj/PLAN.md', { text: PLAN_MD, mtimeMs: 1 })

  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  expect(texts.find(text => /^Plan/.test(text))).toContain('2/6')
  expect(texts.find(text => /^Plan/.test(text))).toContain('PLAN.md')
  expect(texts).toContain('▶ Protobuf over TLS  1. Core')
  expect(texts).toContain('○ Inventory screen  2. Client')
  expect(texts).toContain('○ Chat window  2. Client')
  expect(texts).toContain('○ Open thing  3. Later')
  expect(texts.some(text => /Shipped thing/.test(text))).toBe(false)
  expect(texts.some(text => /Login over HTTPS/.test(text))).toBe(false)
  expect(texts.some(text => /not a task/.test(text))).toBe(false)
  await ui.unmount()
})

test('/chat-pins plan <path> picks the file, and a change to it shows', async ($, on) => {
  engine(on)
  on('command.run', () => ({ text: '' }))
  files.set('/proj/notes/roadmap.md', { text: '- [ ] First\n- [ ] Second\n', mtimeMs: 1 })

  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const answer = await $.command.run({ command: 'chat-pins', args: 'plan notes/roadmap.md' } as never)
  expect(JSON.stringify(answer)).toContain('0/2')

  files.set('/proj/notes/roadmap.md', { text: '- [x] First\n- [ ] Second\n', mtimeMs: 2 })
  const again = await $.command.run({ command: 'chat-pins', args: 'plan' } as never)
  expect(JSON.stringify(again)).toContain('1/2')

  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  expect(texts.find(text => /^Plan/.test(text))).toContain('notes/roadmap.md')
  await ui.unmount()

  const off = await $.command.run({ command: 'chat-pins', args: 'plan off' } as never)
  expect(JSON.stringify(off)).toContain('Plan hidden')
})

test('pins: Claude pins through the tool, the person through the command, both on top', async ($, on) => {
  engine(on)
  on('command.run', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const saved = await $.tool.run({ tool: 'mcp__chat-pins__pin', text: 'Repo is public' } as never)
  expect(saved.deny).toBeUndefined()
  await $.command.run({ command: 'chat-pins', args: 'pin UI in English' } as never)
  await $.command.run({ command: 'chat-pins', args: 'pin Links on top' } as never)
  await $.command.run({ command: 'chat-pins', args: 'unpin 2' } as never)

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  const pinnedAt = texts.findIndex(text => /^Pinned/.test(text))
  expect(texts[pinnedAt]).toBe('Pinned · /pins')
  expect(pinnedAt).toBeLessThan(texts.findIndex(text => /^Links/.test(text)))
  expect(texts.some(text => /Repo is public/.test(text))).toBe(true)
  expect(texts.some(text => /Links on top/.test(text))).toBe(true)
  expect(texts.some(text => /UI in English/.test(text))).toBe(false)
  await ui.unmount()
})

test('pins show whole, wrapped, until the rows run out, then +N more', async ($, on) => {
  engine(on)
  on('command.run', () => ({ text: '' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const long = 'Мод chat-pins: публичный репо github.com/kirimatt/claude-chat-pins, лицензия MIT'
  for (const text of [long, long, long, long]) {
    await $.command.run({ command: 'pins', args: `add ${text}` } as never)
  }

  // 120 columns: a pins column of 38, so each pin takes 3 lines; 9 rows high.
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 120, scroll: { bodyRows: 9 } } as never })
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  const first = texts.findIndex(text => /^ 1 Мод/.test(text))
  expect(first).toBeGreaterThan(-1)
  expect(texts).toContain('   github.com/kirimatt/claude-chat-')
  expect(texts).toContain('   pins, лицензия MIT')
  expect(texts.join('\n')).toContain('лицензия MIT')
  expect(texts.some(text => /^ 2 /.test(text))).toBe(true)
  expect(texts).toContain('+2 more')
  await ui.unmount()

  // 7 rows: the second pin gets one line, cut, and the rest are counted.
  const low = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 120, scroll: { bodyRows: 7 } } as never })
  const lows = (await low.findAll({ type: 'Text' })).map(one => one.text)
  expect(lows.some(text => /^ 2 Мод.*…$/.test(text))).toBe(true)
  expect(lows).toContain('+2 more')
  await low.unmount()
})

test('/pins adds, moves, edits, removes and has Claude shorten', async ($, on) => {
  engine(on)
  on('model.complete', () => ({ value: { isAnswered: true, text: 'Repo public, MIT', usage: {} as never, model: 'haiku' } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const run = async (args: string) => (await $.command.run({ command: 'pins', args } as never)).text

  await run('add one')
  await run('add two')
  await run('add The repository is public on GitHub and the licence is MIT, as agreed')
  expect(await run('mv 3 1')).toBe('1. The repository is public on GitHub and the licence is MIT, as agreed\n2. one\n3. two')
  expect(await run('edit 3 three')).toBe('Pin 3: three')
  expect(await run('rm 2')).toBe('Unpinned: one')
  expect(await run('short')).toBe('1. Repo public, MIT\n2. three')
  expect(await run('short 9')).toBe('No pin 9: there are 2.')
  expect(await run('')).toContain('/pins: list')
})

test('/todos adds, moves, edits, marks, removes; short changes the pane alone', async ($, on) => {
  engine(on)
  on('tool.call', () => ({ result: {} }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'Check the pane', usage: {} as never, model: 'haiku' } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const long = 'Check every column of the pane at 200, 150 and 110 columns before handing it over'
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Write it', status: 'completed', activeForm: 'Writing it' },
      { content: long, status: 'pending', activeForm: long },
      { content: 'Ship', status: 'in_progress', activeForm: 'Shipping' },
    ],
  })
  const run = async (args: string) => (await $.command.run({ command: 'todos', args } as never)).text

  expect(await run('list')).toContain(`1. ✓ Write it\n2. ▶ Shipping\n3. ○ ${long}`)
  expect(await run('add Tag a release')).toBe(`1. ✓ Write it\n2. ▶ Shipping\n3. ○ ${long}\n4. ○ Tag a release`)
  expect(await run('mv 4 3')).toBe(`1. ✓ Write it\n2. ▶ Shipping\n3. ○ Tag a release\n4. ○ ${long}`)
  expect(await run('done 2')).toBe(`1. ✓ Write it\n2. ✓ Ship\n3. ○ Tag a release\n4. ○ ${long}`)
  expect(await run('edit 2 Ship it')).toBe(`1. ✓ Write it\n2. ✓ Ship it\n3. ○ Tag a release\n4. ○ ${long}`)
  expect(await run('start 4')).toBe(`1. ✓ Write it\n2. ✓ Ship it\n3. ▶ ${long}\n4. ○ Tag a release`)
  expect(await run('rm 1')).toBe(`1. ✓ Ship it\n2. ▶ ${long}\n3. ○ Tag a release`)
  expect(await run('short')).toContain('2. ▶ Check the pane')
  expect(await run('rm 9')).toBe('No todo 9: there are 3.')

  // Shortened in the pane; the list itself keeps the words, so Claude writing
  // it again keeps the short form.
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /Check the pane/ }))?.text).toContain('▶')
  await ui.unmount()
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: long, status: 'in_progress', activeForm: long }] })
  expect(await run('')).toContain('1. ▶ Check the pane')
  expect(await run('full')).toBe(`1. ▶ ${long}`)
})

test('Claude manages pins and todos through its tool', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const manage = async (list: string, command: string) =>
    await $.tool.run({ tool: 'mcp__chat-pins__manage', list, command } as never)

  await manage('pins', 'add Repo is public')
  await manage('pins', 'add Licence MIT')
  expect((await manage('pins', 'mv 2 1')).result).toBe('1. Licence MIT\n2. Repo is public')
  await manage('todos', 'add Write tests')
  expect((await manage('todos', 'start 1')).result).toBe('1. ▶ Write tests')
  expect((await manage('nope', 'list')).deny).toBe('list must be "pins" or "todos"')
})

test('/links lists every link newest first, or grouped by host', async ($, on) => {
  engine(on, [
    { role: 'assistant', text: 'https://github.com/a/one https://www.example.com/x https://github.com/b/two', toolUses: [] },
  ])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const run = async (args: string) => (await $.command.run({ command: 'links', args } as never)).text

  expect(await run('')).toBe(
    '3 links, newest first\n1. https://github.com/b/two\n2. https://www.example.com/x\n3. https://github.com/a/one',
  )
  expect(await run('hosts')).toBe(
    '3 links on 2 hosts\n\ngithub.com (2)\n  1. https://github.com/b/two\n  3. https://github.com/a/one\n\nexample.com (1)\n  2. https://www.example.com/x',
  )
})

test('a compaction is told to keep the pins', async ($, on) => {
  engine(on)
  let told: string | undefined
  on('session.compact', (_: unknown, e: { instructions?: string }) => {
    told = e.instructions

    return { messages: [{ role: 'user', text: 'the summary', toolUses: [] }] }
  })
  on('ui.status', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.run({ tool: 'mcp__chat-pins__pin', text: 'Repo is public' } as never)
  await $.session.compact({
    trigger: 'manual',
    instructions: 'focus on the mod',
    messages: [{ role: 'user', text: 'a long chat', toolUses: [] }],
  } as never)

  expect(told).toContain('focus on the mod')
  expect(told).toContain('- Repo is public')

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  expect((await ui.find({ type: 'Text', text: /compacted/ }))?.text).toMatch(/^compacted \d\d:\d\d {2}context /)
  await ui.unmount()
})

test('the status stands over the last column, flush with its header', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.run({ tool: 'mcp__chat-pins__pin', text: 'Repo is public' } as never)

  // 160 columns, gaps of 3: shares of 51, the last 52 wide.
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  const status = await ui.find({ type: 'Text', text: /context/ })
  const box = await ui.find({ type: 'Box', where: (one: { props: { width?: number }; children?: unknown[] }) => one.props.width === 52 } as never)
  expect(status).toBeDefined()
  expect(box).toBeDefined()
  await ui.unmount()
})

test('the head shows how full the context is', async ($, on) => {
  engine(on)
  fillPercent = 91

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 160 } })
  const meter = await ui.find({ type: 'Text', text: /context/ })
  expect(meter?.text).toContain('91%')
  expect(meter?.text).toContain('▰▰▰▰▰▰▰▰▰▱')
  await ui.unmount()
})

test('a pane 9 rows high fits every column into its rows', async ($, on) => {
  const many = Array.from({ length: 30 }, (_, i) => ({
    role: 'assistant' as const,
    text: `https://example.com/page-${i}`,
    toolUses: [] as [],
  }))
  engine(on, many)
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.run({ tool: 'mcp__chat-pins__pin', text: 'Repo is public' } as never)
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'One', status: 'completed', activeForm: 'One' },
      { content: 'Two', status: 'in_progress', activeForm: 'Doing two' },
      { content: 'Three', status: 'pending', activeForm: 'Three' },
    ],
  })

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 200, scroll: { offset: 0, bodyRows: 9 } },
  })
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  // Links: header, 6 rows, "+24 more" = 8 rows under the one-row head.
  expect((await ui.findAll({ type: 'Link' })).length).toBe(6)
  expect(texts).toContain('+24 more')
  // Todos as they go: the done one, the one under way, then the open one.
  const two = texts.indexOf('▶ Doing two')
  expect(two).toBeGreaterThan(-1)
  expect(texts.indexOf('✓ One')).toBeLessThan(two)
  expect(two).toBeLessThan(texts.indexOf('○ Three'))
  // The head is one row: the context meter shares it with the title.
  expect(texts.filter(text => /context/.test(text)).length).toBe(1)
  await ui.unmount()
})

test('todos show whole: done, under way, next; done ones only in lines left over, oldest out first', async ($, on) => {
  engine(on)
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const long = 'Переписываю раскладку панели так, чтобы каждый пункт был виден целиком, с переносом строк'
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Done one', status: 'completed', activeForm: 'x' },
      { content: 'Next A', status: 'pending', activeForm: 'x' },
      { content: 'Rewrite', status: 'in_progress', activeForm: long },
      { content: 'Done two', status: 'completed', activeForm: 'x' },
      { content: 'Next B', status: 'pending', activeForm: 'x' },
      { content: 'Next C', status: 'pending', activeForm: 'x' },
      { content: 'Next D', status: 'pending', activeForm: 'x' },
    ],
  })

  // 120 columns, no pins: a todo column of 59; 7 rows: 6 under the head.
  const small = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 120, scroll: { bodyRows: 7 } } as never })
  const texts = (await small.findAll({ type: 'Text' })).map(one => one.text)
  const at = texts.findIndex(text => text.startsWith('▶ Переписываю'))
  expect(at).toBeGreaterThan(-1)
  expect(texts.join('\n')).toContain('с переносом строк')
  expect(texts.join('\n')).not.toContain('…')
  expect(texts.indexOf('○ Next A')).toBeGreaterThan(at)
  expect(texts).toContain('○ Next B')
  expect(texts).not.toContain('○ Next C')
  // Only what is left to do and not seen counts; the done ones are not shown.
  expect(texts).toContain('+2 more')
  expect(texts.some(text => /Done/.test(text))).toBe(false)
  await small.unmount()

  // With room, the done ones stand above the one under way, in their order.
  const big = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 120, scroll: { bodyRows: 20 } } as never })
  const all = (await big.findAll({ type: 'Text' })).map(one => one.text)
  const under = all.findIndex(text => text.startsWith('▶ Переписываю'))
  expect(all.indexOf('✓ Done one')).toBeLessThan(all.indexOf('✓ Done two'))
  expect(all.indexOf('✓ Done two')).toBeLessThan(under)
  expect(under).toBeLessThan(all.indexOf('○ Next D'))
  expect(all.some(text => /more/.test(text))).toBe(false)
  await big.unmount()

  // One line to spare: the latest done one shows, the older one does not.
  const mid = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 120, scroll: { bodyRows: 9 } } as never })
  const some = (await mid.findAll({ type: 'Text' })).map(one => one.text)
  expect(some).toContain('✓ Done two')
  expect(some).not.toContain('✓ Done one')
  await mid.unmount()
})

test('a todo list all done still shows, as one row', async ($, on) => {
  engine(on)
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.run({ tool: 'mcp__chat-pins__pin', text: 'Repo is public' } as never)
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'One', status: 'completed', activeForm: 'One' },
      { content: 'Two', status: 'completed', activeForm: 'Two' },
    ],
  })

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 200, scroll: { offset: 0, bodyRows: 9 } },
  })
  const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  expect(texts).toContain('Todos 2/2 ✓ all done')
  expect(texts.some(text => /One|Two/.test(text))).toBe(false)
  await ui.unmount()
})
