import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { materializeText } from "./patch-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-diff-engine/shared";
import { PatchBodyStore, patchHunk, patchLine, reverseStoredPatch } from "./stored-patch.js";
import { TargetDocuments, targetBytes } from "./stored-target.js";
import { filesystem } from "./helpers.test.js";

for (const failure of ["none", "write", "cancel"]) test(`stored hunk records replay bodies and clean up: ${failure}`, async t => {
  const fs = await filesystem(), controller = new AbortController(), reason = new Error("hunk storage stopped");
  const context: CommandContext = { fs, cwd: "/work", env: {}, command: "patch", args: [], signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  const documents = new TargetDocuments(new Budget(context, {})), store = new PatchBodyStore(documents);
  Reflect.set(documents.cache, "maxPages", 2); // Explicit small budget exercises spill and cleanup.
  let opened = 0, closed = 0, writes = 0;
  const core = fs, anonymous = core.createAnonymous!.bind(core), write = core.write!.bind(core), release = core.release.bind(core);
  const scratch = new Set<Awaited<ReturnType<typeof anonymous>>["fh"]>();
  t.mock.method(core as Required<typeof core>, "createAnonymous", async (...args: Parameters<typeof anonymous>) => {
    const entry = await anonymous(...args); opened++; scratch.add(entry.fh);
    return entry;
  });
  t.mock.method(core as Required<typeof core>, "write", async (...args: Parameters<typeof write>) => {
    if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384); writes++;
        if (failure === "write") throw reason;
        if (failure === "cancel") controller.abort(reason);
    }
    return write(...args);
  });
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (scratch.delete(args[1])) closed++;
    return release(...args);
  });
  const section = (index: number) => ` section ${index} λ🦀${index === 4095 ? "ø".repeat(16385) : ""}`;
  try {
    const builder = store.beginHunks();
    const append = async () => {
      for (let index = 0; index < 8192; index++) {
        const body = store.begin();
        await body.append({ kind: "-", text: `old ${index}\n` });
        await body.append({ kind: "+", text: `new ${index}\n` });
        await builder.append({ oldStart: index + 1, newStart: index + 3, oldCount: 1, newCount: 1,
          lines: body.lines, section: section(index) });
      }
    };
    if (failure !== "none") await assert.rejects(append(), error => error === reason);
    else {
      await append();
      const patch = { oldPath: "before", newPath: "after", oldEpoch: false, newEpoch: true, hunks: builder.hunks };
      const reverse = reverseStoredPatch(patch);
      assert.equal(reverse.hunks.length, 8192);
      for (const index of [0, 1, 255, 256, 4095, 8191]) {
        const hunk = await patchHunk(reverse, index);
        assert.equal(hunk.oldStart, index + 3); assert.equal(hunk.newStart, index + 1);
        assert.equal(await materializeText(hunk.section!), section(index));
        for (const lineIndex of [0, 1]) {
          const line = await patchLine(hunk, lineIndex);
          assert.equal(line.kind, lineIndex === 0 ? "+" : "-");
          let text = "";
          for await (const bytes of targetBytes(line.text)) text += new TextDecoder().decode(bytes);
          assert.equal(text, `${lineIndex === 0 ? "old" : "new"} ${index}\n`);
        }
      }
      const second = store.beginHunks(), body = store.begin();
      await body.append({ kind: "+", text: "separate\n" });
      await second.append({ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1, lines: body.lines });
      assert.equal(second.hunks.length, 1); assert.equal(builder.hunks.length, 8192);
      assert.equal(await materializeText((await builder.hunks.read(8191)).section!), section(8191));
      await assert.rejects(second.hunks.read(1), RangeError);
    }
  } finally { await store.close(); await documents.close(); }
  assert.ok(writes > 0); assert.equal(closed, opened); assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});
