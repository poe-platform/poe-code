import { BytePath } from "@poe-code/safe-fs/contracts";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import type { Budget } from "safe-bash-diff-engine/shared";

interface Pair {
  left: string | BytePath;
  right: string | BytePath;
  parents: number;
  nested: boolean;
  leftEntry?: boolean;
  rightEntry?: boolean;
}
interface Record extends Omit<Pair, "left" | "right"> {
  left: string;
  right: string;
  leftBytes?: boolean;
  rightBytes?: boolean;
}

/** Pending comparisons and ancestry links share one caller-backed page cache. */
export class StoredPairs {
  readonly storage: PagedStorage;
  length = 0;
  private head = 0;
  private releaseCurrent: (() => void) | undefined;
  constructor(private readonly budget: Budget) {
    this.storage = new PagedStorage(budget.context);
  }

  private async append(pair: Pair, previous: number): Promise<number> {
    const left = typeof pair.left === "string" ? pair.left : decodeBytes(pair.left.bytes(), "latin1");
    const right = typeof pair.right === "string" ? pair.right : decodeBytes(pair.right.bytes(), "latin1");
    // Admit JSON escaping, encoded chunks and the decoded record before serializing.
    const release = this.budget.context.memoryBudget?.reserve(512 + (left.length + right.length) * 32);
    try {
      const text = JSON.stringify({ ...pair, left, right, leftBytes: typeof pair.left !== "string", rightBytes: typeof pair.right !== "string" });
      const start = this.storage.allocate(16), header = new Uint8Array(16);
      for (let offset = 0; offset < text.length;) {
        this.budget.step(); const pause = this.budget.checkpoint(); if (pause) await pause;
        let end = Math.min(text.length, offset + 4096);
        const last = text.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff && end < text.length) end--;
        await this.storage.append(encodeBytes(text.slice(offset, end)));
        offset = end;
      }
      const view = new DataView(header.buffer);
      view.setFloat64(0, previous, true);
      view.setFloat64(8, this.storage.allocate(0) - start - 16, true);
      await this.storage.write(start, header);
      return start;
    } finally { release?.(); }
  }

  private async read(position: number) {
    this.budget.step(); const pause = this.budget.checkpoint(); if (pause) await pause;
    const header = await this.storage.read(position, 16), view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const previous = view.getFloat64(0, true), length = view.getFloat64(8, true);
    const release = this.budget.context.memoryBudget?.reserve(512 + length * 6);
    try {
      const decoder = new TextDecoder();
      let text = "";
      for (let offset = 0; offset < length; offset += 16384) {
        this.budget.step(); const pause = this.budget.checkpoint(); if (pause) await pause;
        text += decoder.decode(await this.storage.read(position + 16 + offset, Math.min(16384, length - offset)), { stream: true });
      }
      const record = JSON.parse(text + decoder.decode()) as Record;
      const pair: Pair = { ...record,
        left: record.leftBytes ? new BytePath(encodeBytes(record.left, "latin1")) : record.left,
        right: record.rightBytes ? new BytePath(encodeBytes(record.right, "latin1")) : record.right };
      return { pair, previous, release };
    } catch (error) { release?.(); throw error; }
  }

  async push(pair: Pair): Promise<void> {
    this.head = await this.append(pair, this.head);
    this.length++;
  }

  async pop(): Promise<Pair> {
    this.releaseCurrent?.(); this.releaseCurrent = undefined;
    const record = await this.read(this.head);
    this.releaseCurrent = record.release;
    this.head = record.previous;
    this.length--;
    return record.pair;
  }

  async parents(parent: number, left: string | undefined, right: string | undefined): Promise<{ parent: number; cycle?: "left" | "right" }> {
    let rightLoop = false;
    for (let position = parent; position;) {
      const record = await this.read(position);
      try {
        if (left !== undefined && left === record.pair.left) return { parent, cycle: "left" };
        rightLoop ||= right !== undefined && right === record.pair.right;
        position = record.pair.parents;
      } finally { record.release?.(); }
    }
    if (rightLoop) return { parent, cycle: "right" };
    return { parent: await this.append({ left: left ?? "", right: right ?? "", parents: parent, nested: false }, 0) };
  }

  async close(): Promise<void> {
    this.releaseCurrent?.(); this.releaseCurrent = undefined;
    await this.storage.close();
  }
}
