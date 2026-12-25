import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { IndexedDocument } from "safe-bash-diff-engine/document";
import type { Budget } from "safe-bash-diff-engine/shared";
import type { IndexedGroup } from "./indexed-output.js";

/** All possible matches are forced when their hashes are unique and ordered.
 * Ambiguous hashes or reordered matches leave the original LCS tie rules in charge.
 * Hashes only select candidates: equality still verifies the complete line bytes.
 */
export async function orderedGroups(old: IndexedDocument, next: IndexedDocument, prefix: number,
  oldCount: number, newCount: number, budget: Budget, emit: (group: IndexedGroup) => Promise<void>): Promise<boolean> {
  const slots = oldCount * 2 + 1;
  const bytes = slots * 8 + newCount * 4;
  // Do not spend more scratch storage than the admitted LCS matrix, or encode
  // positions beyond uint32. Tiny changes are cheaper on the existing path.
  if (!oldCount || !newCount || oldCount >= 0xffffffff || bytes >= (oldCount + 1) * (newCount + 1) * 4) return false;
  const storage = new PagedStorage(budget.context);
  budget.context.registerCleanup?.(() => storage.close());
  try {
    const base = storage.allocate(bytes), matches = base + slots * 8;
    for (let row = 0; row < oldCount; row++) {
      const { hash } = await old.line(prefix + row);
      for (let slot = hash % slots; ; slot = (slot + 1) % slots) {
        budget.step();
        const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        const record = await storage.read(base + slot * 8, 8);
        const view = new DataView(record.buffer, record.byteOffset, 8);
        if (!view.getUint32(4, true)) {
          view.setUint32(0, hash, true); view.setUint32(4, row + 1, true);
          await storage.write(base + slot * 8, record);
          break;
        }
        if (view.getUint32(0, true) === hash) return false;
      }
    }
    let previous = -1;
    for (let column = 0; column < newCount; column++) {
      const { hash } = await next.line(prefix + column);
      for (let slot = hash % slots; ; slot = (slot + 1) % slots) {
        budget.step();
        const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        const record = await storage.read(base + slot * 8, 8);
        const view = new DataView(record.buffer, record.byteOffset, 8);
        const row = view.getUint32(4, true) - 1;
        if (row < 0) break;
        if (view.getUint32(0, true) !== hash) continue;
        if (await old.equal(prefix + row, next, prefix + column)) {
          if (row <= previous) return false;
          previous = row;
          await storage.write(matches + column * 4, record.subarray(4));
        }
        break;
      }
    }
    // No groups are emitted until every candidate has passed the ordering check.
    let row = 0, column = 0;
    for (let at = 0; at <= newCount; at++) {
      budget.step();
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      let match = oldCount;
      if (at < newCount) {
        const record = await storage.read(matches + at * 4, 4);
        match = new DataView(record.buffer, record.byteOffset, 4).getUint32(0, true) - 1;
        if (match < 0) continue;
      }
      if (row < match || column < at) await emit({ oldStart: prefix + row, newStart: prefix + column,
        oldCount: match - row, newCount: at - column });
      row = match + 1; column = at + 1;
    }
    return true;
  } finally { await storage.close(); }
}
