import type { ErrorMsg, FromWorker, ReadyMsg, ResultMsg, SearchMsg, SnapHit, ToWorker } from "@shared/protocol.ts";
import EngineWorker from "@engine/worker.ts?worker";

type Pending = { resolve: (m: never) => void; reject: (e: Error) => void };

export class EngineError extends Error {
  code: ErrorMsg["code"];
  constructor(m: ErrorMsg) {
    super(m.message);
    this.code = m.code;
  }
}

/** Promise wrapper around the search worker (shared/protocol.ts). */
export class EngineClient {
  private worker = new EngineWorker();
  private next = 1;
  private pending = new Map<number, Pending>();
  private readyP: Promise<ReadyMsg>;

  constructor(graphUrl: string, venuesUrl: string) {
    this.readyP = new Promise<ReadyMsg>((resolve, reject) => {
      this.initWait = { resolve: resolve as Pending["resolve"], reject };
    });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
    const crash = (msg: string) => {
      const err = new Error(msg);
      this.initWait?.reject(err);
      this.initWait = null;
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.worker.onerror = (e) => crash(e.message || "The search worker crashed");
    this.worker.onmessageerror = () => crash("The search worker sent an unreadable message");
    this.send({ type: "init", graphUrl, venuesUrl });
  }
  private initWait: Pending | null = null;

  private send(m: ToWorker) {
    this.worker.postMessage(m);
  }

  private onMessage(m: FromWorker) {
    if (m.type === "ready") {
      this.initWait?.resolve(m as never);
      this.initWait = null;
    } else if (m.type === "error" && m.reqId === null) {
      this.initWait?.reject(new EngineError(m));
      this.initWait = null;
    } else if (m.reqId !== null) {
      const p = this.pending.get(m.reqId);
      if (!p) return;
      this.pending.delete(m.reqId);
      if (m.type === "error") p.reject(new EngineError(m));
      else p.resolve(m as never);
    }
  }

  ready(): Promise<ReadyMsg> {
    return this.readyP;
  }

  private request<T>(build: (reqId: number) => ToWorker): { id: number; promise: Promise<T> } {
    const id = this.next++;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending["resolve"], reject });
    });
    this.send(build(id));
    return { id, promise };
  }

  async snap(points: { lon: number; lat: number }[], maxDistM?: number): Promise<(SnapHit | null)[]> {
    const r = await this.request<{ results: (SnapHit | null)[] }>((reqId) => ({ type: "snap", reqId, points, maxDistM })).promise;
    return r.results;
  }

  /** Starts a search; `cancel()` drops it. A newer search also cancels older ones in the worker. */
  search(opts: Omit<SearchMsg, "type" | "reqId">): { promise: Promise<ResultMsg>; cancel: () => void } {
    const { id, promise } = this.request<ResultMsg>((reqId) => ({ type: "search", reqId, ...opts }));
    return {
      promise,
      cancel: () => {
        this.pending.delete(id);
        this.send({ type: "cancel", reqId: id });
      },
    };
  }
}
