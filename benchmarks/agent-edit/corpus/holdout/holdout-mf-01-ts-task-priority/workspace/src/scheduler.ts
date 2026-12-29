import { TaskQueue } from "./queue.ts";
import { createTask } from "./task.ts";

export class Scheduler {
  private readonly queue = new TaskQueue();

  submit(id: string): void {
    this.queue.enqueue(createTask(id));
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
