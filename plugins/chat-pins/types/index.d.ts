export type PinnedLink = { url: string; from: 'user' | 'claude'; at: number }

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export type Todo = { id: string; text: string; active?: string; status: TodoStatus }

export type PlanItem = { text: string; status: TodoStatus; section?: string }

export type Plan = {
  // Absolute path of the file read, or null when there is none.
  path: string | null
  name: string
  mtimeMs: number
  items: PlanItem[]
}

export type Pin = { id: string; text: string; by: 'user' | 'claude'; at: number }

export type ContextFill = { percent?: number; tokens?: number; window?: number }

export type ChatTitle = { text: string; isGuess: boolean }

export type Reminder = {
  id: string
  text: string
  createdAt: number
  dueAt?: number
  firedAt?: number
}

export type Compaction = {
  isRunning: boolean
  trigger?: string
  startedAt?: number
  finishedAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'chat-pins': {
      links: Shaped<PinnedLink[]>
      todos: Shaped<Todo[]>
      todoShorts: Shaped<Record<string, string>>
      title: Shaped<ChatTitle>
      compaction: Shaped<Compaction>
      reminders: Shaped<Reminder[]>
      cleared: Shaped<string[]>
      planPath: Shaped<string>
      plan: Shaped<Plan>
      pins: Shaped<Pin[]>
      context: Shaped<ContextFill>
    }
  }
}
