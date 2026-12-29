import { TaskQueue } from "./queue.ts";
import { createTask, type TaskOptions } from "./task.ts";

export class Scheduler {
  private readonly queue = new TaskQueue();

  submit(id: string, options: TaskOptions = {}): void {
    this.queue.enqueue(createTask(id, options));
  }

  drainIds(): string[] {
    const out: string[] = [];
    for (;;) {
      const next = this.queue.dequeue();
      if (!next) break;
      out.push(next.id);
    }
    return out;
  }
}
