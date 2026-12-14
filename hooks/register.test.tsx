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
function engine(on: any) {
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
  on('audio.play', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.messages', () => ({ value: [] }))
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
  expect((await ui.find({ type: 'Text', text: /Задачи/ }))?.text).toContain('1/3')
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
  const linksAt = texts.findIndex(text => /Ссылки/.test(text))
  const todosAt = texts.findIndex(text => /Задачи/.test(text))
  expect(linksAt).toBeGreaterThan(-1)
  expect(linksAt).toBeLessThan(todosAt)
  expect(texts[linksAt]).toContain('2')

  const hrefs = (await ui.findAll({ type: 'Link' })).map(one => one.props.href)
  expect(hrefs).toEqual(['https://new.example.com/b', 'https://old.example.com/a'])
  await ui.unmount()
})
