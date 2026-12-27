import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { ByteSource } from "safe-bash-contracts";
import { SortStorage } from "./records.js";

type Run = { store: PagedStorage; start: number; end: number };
type Cursor = { run: Run; position: number; block: Uint8Array; offset: number; length: number; done: boolean };

/** Each block contains uint16 lengths and payloads, followed by 0xffff padding.
 * Runs own their stores so completed merge passes release their scratch space. */
export class PackedRuns {
  private readonly bins: Run[][] = [];
  constructor(private readonly resources: SortStorage, private readonly direction: number) {}

  async save(blocks: ByteSource): Promise<Run> {
    const store = this.resources.acquire();
    const start = store.allocate(0);
    let end = start;
    for await (const block of blocks) {
      await store.append(block);
      end += block.length;
    }
    return { store, start, end };
  }

  async add(blocks: ByteSource): Promise<void> {
    let run = await this.save(blocks);
    for (let level = 0; ; level++) {
      const bin = this.bins[level] ??= [];
      bin.push(run);
      if (bin.length < this.resources.limits.mergeFanIn) return;
      run = await this.save(this.merge(bin));
      for (const old of bin) await this.resources.release(old.store);
      bin.length = 0;
    }
  }

  async *finish(): ByteSource {
    const runs = this.bins.flat();
    while (runs.length > this.resources.limits.mergeFanIn) {
      const group = runs.splice(0, this.resources.limits.mergeFanIn);
      const run = await this.save(this.merge(group));
      for (const old of group) await this.resources.release(old.store);
      runs.push(run);
    }
    yield* this.merge(runs);
  }

  private async *merge(runs: readonly Run[]): ByteSource {
    const cursors: Cursor[] = runs.map(run => ({ run, position: run.start, block: new Uint8Array(0), offset: 0, length: 0, done: false }));
    const block = new Uint8Array(16 * 1024);
    let used = 0;
    while (true) {
      this.resources.context.signal.throwIfAborted();
      let winner: typeof cursors[number] | undefined;
      for (const cursor of cursors) {
        if (cursor.done) continue;
        if (cursor.offset + 2 > cursor.block.length || (cursor.block[cursor.offset] === 255 && cursor.block[cursor.offset + 1] === 255)) {
          if (cursor.position === cursor.run.end) { cursor.done = true; continue; }
          cursor.block = await cursor.run.store.read(cursor.position, 16 * 1024);
          cursor.position += cursor.block.length;
          cursor.offset = 0;
        }
        cursor.length = cursor.block[cursor.offset]! + 256 * cursor.block[cursor.offset + 1]!;
        if (winner) {
          const length = Math.min(cursor.length, winner.length);
          let order = 0, inspected = 0;
          while (inspected < length) {
            order = cursor.block[cursor.offset + 2 + inspected]! - winner.block[winner.offset + 2 + inspected]!;
            inspected++;
            if (order) break;
          }
          const checkpoint = this.resources.work.charge(2 * inspected + 1);
          if (checkpoint) await checkpoint;
          if ((order || cursor.length - winner.length) * this.direction >= 0) continue;
        }
        winner = cursor;
      }
      if (!winner) break;
      const size = winner.length + 2;
      const checkpoint = this.resources.work.charge(size);
      if (checkpoint) await checkpoint;
      if (used + size > block.length) {
        block.fill(255, used, used + 2);
        yield block;
        used = 0;
      }
      for (let i = 0; i < size; i++) block[used + i] = winner.block[winner.offset + i]!;
      used += size;
      winner.offset += size;
    }
    if (used) {
      block.fill(255, used, used + 2);
      yield block;
    }
  }
}
