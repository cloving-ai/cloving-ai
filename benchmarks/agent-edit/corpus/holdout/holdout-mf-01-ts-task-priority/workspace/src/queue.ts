import type { TaskItem } from "./task.ts";

export class TaskQueue {
  private readonly items: TaskItem[] = [];

  enqueue(item: TaskItem): void {
    this.items.push(item);
  }

  dequeue(): TaskItem | undefined {
    return this.items.shift();
  }

  size(): number {
    return this.items.length;
  }
}
