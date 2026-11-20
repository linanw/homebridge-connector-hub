// A hub handles one exchange at a time. User controls can pass queued reads,
// while controls themselves always retain their arrival order.
class HubQueue {
  private controls: (() => Promise<void>)[] = [];
  private reads: (() => Promise<void>)[] = [];
  private running = false;

  enqueue<T>(task: () => Promise<T>, control: boolean): Promise<T> {
    return new Promise((resolve, reject) => {
      (control ? this.controls : this.reads).push(async () => {
        try {
          resolve(await task());
        } catch (err) {
          reject(err);
        }
      });
      if (!this.running) {
        void this.drain();
      }
    });
  }

  private async drain() {
    this.running = true;
    let next: (() => Promise<void>) | undefined;
    while ((next = this.controls.shift() || this.reads.shift())) {
      await next();
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    this.running = false;
  }
}

const queues = new Map<string, HubQueue>();

export function queueForHub(ip: string) {
  let queue = queues.get(ip);
  if (!queue) {
    queue = new HubQueue();
    queues.set(ip, queue);
  }
  return queue;
}
