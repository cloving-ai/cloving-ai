import type { TaskItem } from "./task.ts";

export class TaskQueue {
  private readonly items: TaskItem[] = [];

  enqueue(item: TaskItem): void {
    this.items.push(item);
    this.items.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAt - b.createdAt;
    });
  }

  dequeue(): TaskItem | undefined {
    return this.items.shift();
  }

  size(): number {
    return this.items.length;
  }
}
