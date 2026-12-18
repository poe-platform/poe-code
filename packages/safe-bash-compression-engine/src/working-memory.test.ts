import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats, profiles } from "./options.js";
import { DecodedBudget } from "./stream.js";

const parse = createOptionsParser([...profiles, { ...formats.xz, format: "xz", names: ["xz"] }]);

for (const format of ["gzip", "bzip2", "xz", "zstd"]) {
  for (const file of [false, true]) test(`${format} denies working memory before publishing ${file ? "a file" : "stdout"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", Uint8Array.of(65));
    const reason = new Error("working memory denied");
    const args = file ? ["-1", "/input"] : ["-1c"];
    const context: CommandContext = {
      command: format, args, cwd: "/", env: {}, fs, stdin: toByteSource("A"),
      stdout: { async write() { assert.fail("published without admission"); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
      memoryBudget: { reserve() { throw reason; } },
    };
    const options = parse(format, args);
    await assert.rejects(async () => {
      const [plan] = await planOperands(context, options);
      await runOperand(context, plan!, options, new DecodedBudget());
    }, error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/input"), Uint8Array.of(65));
    if (file) await assert.rejects(statFusePath(fs, `/input${formats[options.format].suffix}`), { code: "ENOENT" });
  });
}

function accounting() {
  let live = 0;
  const reservations = new Map<number, number>();
  return {
    get live() { return live; }, reservations,
    reserve(bytes: number) {
      assert.ok(bytes > 0);
      live += bytes;
      reservations.set(bytes, (reservations.get(bytes) ?? 0) + 1);
      let released = false;
      return () => {
        assert.equal(released, false, "reservation released twice");
        released = true;
        live -= bytes;
        reservations.set(bytes, reservations.get(bytes)! - 1);
      };
    },
  };
}

for (const format of ["gzip", "bzip2", "xz", "zstd"]) {
  for (const outcome of ["success", "sink", "source", "abort"] as const) {
    test(`${format} retains working storage during writes and releases it after ${outcome}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const budget = accounting();
      const controller = new AbortController();
      const reason = new Error(outcome);
      let writes = 0;
      const context: CommandContext = {
        command: format, args: ["-1c"], cwd: "/", env: {}, fs,
        stdin: (async function* () { yield Uint8Array.of(65); if (outcome === "source") throw reason; })(),
        stdout: { async write(chunk) {
          writes++;
          assert.ok(budget.live >= chunk.byteLength);
          if (format !== "gzip") assert.ok(budget.live > 1024 * 1024, "native memory remains admitted");
          const pending = budget.live;
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(budget.live, pending, "storage retained while sink is pending");
          if (outcome === "sink") throw reason;
          if (outcome === "abort") controller.abort(reason);
        } },
        stderr: { async write() {} }, signal: controller.signal, memoryBudget: budget,
      };
      const options = parse(format, context.args);
      const [plan] = await planOperands(context, options);
      const running = runOperand(context, plan!, options, new DecodedBudget());
      if (outcome === "success") { await running; assert.ok(writes > 0); }
      else await assert.rejects(running, error => error === reason);
      assert.equal(budget.live, 0);
    });
  }
}

for (const format of ["gzip", "bzip2", "xz", "zstd"] as const) {
  test(`${format} file publication retains working memory and releases it after decoding`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const plain = Uint8Array.of(65);
    await writeFuseFile(fs, "/input", plain);
    const budget = accounting();
    const context: CommandContext = {
      command: format, args: [], cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() {} }, signal: new AbortController().signal, memoryBudget: budget,
    };
    const options = parse(format, ["-1", "/input"]);
    const [plan] = await planOperands(context, options);
    const publish = fs.publish!;
    let writes = 0;
    Object.defineProperty(fs, "publish", { value: (...[parent, name, source, settings]: Parameters<typeof publish>) => publish(parent, name, (async function* () {
      for await (const chunk of source) {
        const held = budget.live;
        assert.ok(held >= chunk.length);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(budget.live, held);
        writes++;
        yield chunk;
      }
    })(), settings) });
    await runOperand(context, plan!, options, new DecodedBudget());
    assert.equal(budget.live, 0);
    assert.ok(writes);
    const decode = parse(format, ["-df", plan!.destination!]);
    const [decodedPlan] = await planOperands(context, decode);
    await runOperand(context, decodedPlan!, decode, new DecodedBudget());
    assert.deepEqual(await readFuseFile(fs, "/input"), plain);
    assert.equal(budget.live, 0);
    if (format === "bzip2") assert.ok(budget.reservations.has(5000));
    if (format === "zstd") assert.ok(budget.reservations.has(128 * 1024));
  });
}
