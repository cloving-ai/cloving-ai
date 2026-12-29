export class RingBuffer<T> {
  private readonly capacity: number;
  private readonly items: (T | undefined)[];
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be > 0");
    }
    this.capacity = capacity;
    this.items = new Array<T | undefined>(capacity);
  }

  push(value: T): void {
    const tail = (this.head + this.count) % this.capacity;
    this.items[tail] = value;
    if (this.count === this.capacity) {
      this.head = (this.head + 1) % this.capacity;
    } else {
      this.count += 1;
    }
  }

  peek(): T | undefined {
    return this.count === 0 ? undefined : this.items[this.head];
  }

  size(): number {
    return this.count;
  }

  drain(limit = this.count): T[] {
    const take = Math.max(0, Math.min(limit, this.count));
    const out: T[] = [];
    for (let i = 0; i < take; i++) {
      const idx = (this.head + i) % this.capacity;
      out.push(this.items[idx] as T);
      this.items[idx] = undefined;
    }
    this.head = (this.head + take) % this.capacity;
    this.count -= take;
    return out;
  }
}
