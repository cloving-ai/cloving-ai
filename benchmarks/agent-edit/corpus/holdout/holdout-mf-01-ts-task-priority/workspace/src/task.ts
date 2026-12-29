export const DEFAULT_PRIORITY = 0;

export interface TaskItem {
  readonly id: string;
}

export function createTask(id: string): TaskItem {
  return { id };
}
