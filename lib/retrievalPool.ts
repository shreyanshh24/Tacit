import { Worker } from "node:worker_threads";
import path from "node:path";
import { requireProjectId } from "./projectScope";

type Hit = { id: number; score: number };
type Task = {
  input: { vector: number[]; limit: number; project: number };
  resolve: (hits: Hit[]) => void;
  reject: (error: Error) => void;
};

/** One outstanding scan per reader. Never queue an unbounded number of requests. */
export class RetrievalPool {
  private readers = new Map<Worker, Task | null>();
  private waiting: Task[] = [];
  private closed = false;

  constructor(
    private readonly database: string,
    private readonly root = process.cwd(),
    private readonly size = 2,
    private readonly capacity = 32,
  ) {
    if (![size, capacity].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("Invalid pool size");
  }

  async rank(vector: number[], limit: number, project: number): Promise<Hit[]> {
    requireProjectId(project);
    if (this.closed) throw new Error("Retrieval pool closed");
    const active = [...this.readers.values()].filter(Boolean).length;
    if (this.waiting.length + active >= this.capacity) throw new Error("Retrieval pool busy");
    return new Promise((resolve, reject) => {
      this.waiting.push({ input: { vector, limit, project }, resolve, reject });
      this.dispatch();
    });
  }

  private dispatch() {
    while (this.waiting.length) {
      const task = this.waiting.shift()!;
      try {
        let reader = [...this.readers].find(([, current]) => !current)?.[0];
        if (!reader) {
          if (this.readers.size >= this.size) {
            this.waiting.unshift(task);
            return;
          }
          reader = this.start();
        }
        reader.ref();
        reader.postMessage(task.input);
        this.readers.set(reader, task);
      } catch (err) {
        task.reject(err as Error);
      }
    }
  }

  private start() {
    const reader = new Worker(path.join(this.root, "lib", "retrievalWorker.mjs"), {
      workerData: this.database, execArgv: [],
    });
    this.readers.set(reader, null);
    reader.on("message", (hits: Hit[]) => {
      if (!this.readers.has(reader)) return;
      this.readers.get(reader)?.resolve(hits);
      this.readers.set(reader, null);
      reader.unref();
      this.dispatch();
    });
    const fail = (error: Error) => {
      this.readers.get(reader)?.reject(error);
      if (this.readers.delete(reader)) this.dispatch();
    };
    reader.once("error", fail);
    reader.once("exit", code => fail(new Error("Retrieval worker exited " + code)));
    return reader;
  }

  async close() {
    this.closed = true;
    const error = new Error("Retrieval pool closed");
    for (const task of this.waiting.splice(0)) task.reject(error);
    const stops = [];
    for (const [reader, task] of this.readers) {
      task?.reject(error);
      stops.push(reader.terminate());
    }
    this.readers.clear();
    await Promise.all(stops);
  }
}
