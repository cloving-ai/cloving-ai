export const DEFAULT_PRIORITY = 0;

export interface TaskItem {
  readonly id: string;
  readonly priority: number;
  readonly createdAt: number;
}

export interface TaskOptions {
  readonly priority?: number;
  readonly createdAt?: number;
}

export function createTask(id: string, options: TaskOptions = {}): TaskItem {
  return {
    id,
    priority: options.priority ?? DEFAULT_PRIORITY,
    createdAt: options.createdAt ?? 0,
  };
}
