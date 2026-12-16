import { Budget, ToolError } from "safe-bash-diff-engine/shared";
import type { IndexedDocument } from "safe-bash-diff-engine/document";
import { coordinateLine } from "./coordinate-line.js";
import { patchHunks, patchLine, type ReplayPatch } from "./stored-patch.js";
import { TargetDocuments, TargetOutput } from "./stored-target.js";
import type { FilePatch, HunkBuilder, HunkLineBuilder, IndexedUnifiedCursor } from "./unified.js";

/** Only diff's ed commands are interpreted; scripts never invoke an editor or shell. */
export async function parseEd<Lines, Hunks>(cursor: IndexedUnifiedCursor, budget: Budget, target: string | undefined,
  createLines: () => HunkLineBuilder<Lines>, createHunks: () => HunkBuilder<Lines, Hunks>): Promise<FilePatch<Lines, Hunks>[]> {
  budget.file();
  const builder = createHunks(), input = cursor.input;
  const matches = (index: number, text: string) => input.matches ? input.matches(index, text) : input.read(index).then(line => line === text);
  let current = 0;
  while (cursor.index < input.length) {
    const prefix = (await input.read(cursor.index, 8))!;
    if (prefix.startsWith("Index: ") || prefix.startsWith("diff ") || prefix.startsWith("--- ") || prefix.startsWith("*** ")) break;
    if (prefix === "") { cursor.index++; continue; }
    const command = await coordinateLine(input, cursor.index++, budget);
    const operation = command.shape.at(-1);
    const address = command.shape.slice(0, -1);
    if (!operation || !"acd".includes(operation) || !["0", "0,0", ""].includes(address)
      || (address === "" && operation !== "a")) throw new ToolError("unsupported ed patch command");
    const first = command.fields[0]?.value ?? current;
    const last = command.fields[1]?.value ?? first;
    if (![first, last].every(Number.isSafeInteger) || first < 0 || last < first || (operation !== "a" && first === 0)) throw new ToolError("invalid ed patch range");
    if (last > budget.limits.maxLines) throw new ToolError("ed coordinate exceeds line limit");
    budget.hunk();
    const lines = createLines();
    let count = 0;
    if (operation !== "d") {
      let quotedDot = false;
      while (cursor.index < input.length && !await matches(cursor.index, ".")) {
        const index = cursor.index++;
        // diff -e quotes a literal dot as '..', followed by s/.// after the terminator.
        quotedDot = await matches(index, "..") && await matches(index + 1, ".") && await matches(index + 2, "s/.//");
        const text = input.body ? await input.body(index, quotedDot ? 1 : 0, false, true)
          : `${(await input.read(index))!.slice(quotedDot ? 1 : 0)}\n`;
        await lines.append({ kind: "+", text });
        budget.step();
        const pause = budget.checkpoint(); if (pause) await pause;
        if (++count > budget.limits.maxLines) throw new ToolError("ed body line limit exceeded");
      }
      if (cursor.index >= input.length) throw new ToolError("truncated ed patch body");
      cursor.index++;
      if (quotedDot) cursor.index++;
    }
    const oldStart = operation === "a" ? last : first;
    const oldCount = operation === "a" ? 0 : last - first + 1;
    const newStart = operation === "a" ? last + 1 : first;
    await builder.append({ oldStart, oldCount, newStart, newCount: count, lines: lines.lines });
    current = newStart + count - 1;
  }
  return [{ oldPath: target ?? "/dev/null", newPath: target ?? "/dev/null", oldEpoch: false, newEpoch: false,
    format: "ed", hunks: builder.hunks, ...(target === undefined ? { unlocated: true } : {}) }];
}

export async function applyEd(patch: ReplayPatch, original: IndexedDocument, documents: TargetDocuments): Promise<IndexedDocument> {
  let current = original;
  for await (const [, hunk] of patchHunks(patch)) {
    const start = hunk.oldCount ? hunk.oldStart - 1 : hunk.oldStart;
    if (start > current.length || start + hunk.oldCount > current.length) throw new ToolError("ed address outside target");
    const output = new TargetOutput(documents);
    try {
      for (let index = 0; index < start; index++) await output.append({ document: current, index });
      for (let index = 0; index < hunk.lines.length; index++) await output.append((await patchLine(hunk, index)).text);
      for (let index = start + hunk.oldCount; index < current.length; index++) await output.append({ document: current, index });
      const next = await output.finish();
      if (current !== original) await documents.release(current);
      current = next;
    } finally { await output.close(); }
  }
  return current;
}
