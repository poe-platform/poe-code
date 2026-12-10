import { FsError, isErrnoCode } from "@poe-code/safe-fs/contracts";
import { guestSource } from "../src/fuse-sources.js";
import { readFrames, writeFrame } from "./transport.mjs";

export class BridgeClient {
  #input;
  #output;
  #pending = new Map();
  #sources = new Map();
  #sourceErrors = new Map();
  #nextRequest = 1;
  #nextSource = 1;
  #lifetime = new AbortController();
  #stopping;
  #resolveInitial;
  #rejectInitial;
  #initialized = false;

  constructor(input, output) {
    this.#input = input;
    this.#output = output;
    this.initial = new Promise((resolve, reject) => {
      this.#resolveInitial = resolve;
      this.#rejectInitial = reject;
    });
    this.initial.catch(() => {});
    this.closed = this.#read().then(
      () => this.#stop(new Error("Bridge connection closed")),
      error => this.#stop(error),
    );
  }

  async #read() {
    const active = new Set();
    for await (const { type, id, payload } of readFrames(this.#input)) {
      if (type === 0) {
        if (this.#initialized) throw new Error("Duplicate bridge initialization");
        this.#initialized = true;
        this.#resolveInitial(JSON.parse(payload.toString("utf8")));
      } else if (type === 2 || type === 3) {
        const pending = this.#pending.get(id);
        if (!pending) continue; // A cancelled request may have already settled.
        if (type === 2) pending.resolve(payload);
        else {
          const message = payload.toString("utf8");
          const code = message.split(":", 1)[0];
          pending.reject(this.#sourceErrors.has(message) ? this.#sourceErrors.get(message) :
            new FsError(isErrnoCode(code) ? code : "EIO", { syscall: "fuse", message }));
        }
      } else if (type === 5 || type === 8) {
        if (payload.length !== 4 || active.size >= 64) throw new Error("Invalid bridge source request");
        const task = this.#source(type, id, payload.readUInt32LE());
        active.add(task);
        task.catch(error => this.close(error)).finally(() => active.delete(task));
      } else throw new Error("Unexpected bridge frame type");
    }
  }

  async #source(type, id, sourceId) {
    const source = this.#sources.get(sourceId);
    try {
      if (!source) throw new FsError("EBADF", { syscall: "publish" });
      if (type === 8) {
        await source.close();
        await writeFrame(this.#output, 6, id, Buffer.from([0]));
      } else {
        const next = await source.next();
        await writeFrame(this.#output, 6, id, next.done ? Buffer.from([0]) :
          Buffer.concat([Buffer.from([1]), next.value]));
      }
    } catch (error) {
      const marker = "EIO:bridge-source:" + sourceId;
      this.#sourceErrors.set(marker, error);
      await writeFrame(this.#output, 7, id, Buffer.from(marker));
    }
  }

  request = (frame, { signal } = {}) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.#lifetime.signal.aborted) return Promise.reject(this.#lifetime.signal.reason);
    if (this.#pending.size >= 64 || this.#nextRequest > 0xffffffff) {
      return Promise.reject(new FsError("ENOSPC", { syscall: "fuse" }));
    }
    const id = this.#nextRequest++;
    return new Promise((resolve, reject) => {
      const finish = (done, value) => {
        this.#pending.delete(id);
        signal?.removeEventListener("abort", abort);
        done(value);
      };
      const abort = () => {
        finish(reject, signal.reason);
        writeFrame(this.#output, 4, id, Buffer.alloc(0)).catch(error => this.close(error));
      };
      this.#pending.set(id, {
        resolve: value => finish(resolve, value),
        reject: error => finish(reject, error),
      });
      signal?.addEventListener("abort", abort, { once: true });
      writeFrame(this.#output, 1, id, frame).catch(error => this.close(error));
    });
  };

  registerSource = (source, signal) => {
    this.#lifetime.signal.throwIfAborted();
    if (this.#sources.size >= 64 || this.#nextSource > 0xffffffff) {
      throw new FsError("ENOSPC", { syscall: "publish" });
    }
    const id = this.#nextSource++;
    const reader = guestSource(source, signal ? AbortSignal.any([signal, this.#lifetime.signal]) : this.#lifetime.signal);
    this.#sources.set(id, reader);
    return { id, retire: async () => {
      this.#sources.delete(id);
      this.#sourceErrors.delete("EIO:bridge-source:" + id);
      await reader.close();
    } };
  };

  #stop(reason) {
    if (!this.#stopping) {
      this.#lifetime.abort(reason);
      this.#rejectInitial(reason);
      for (const pending of this.#pending.values()) pending.reject(reason);
      const sources = [...this.#sources.values()];
      this.#sources.clear();
      this.#sourceErrors.clear();
      this.#stopping = Promise.allSettled(sources.map(source => source.close()));
    }
    return this.#stopping;
  }

  async close(reason = new Error("Bridge connection closed")) {
    await this.#stop(reason);
    this.#input.destroy();
    await this.closed;
  }
}
