import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { shellValueBytes } from "../../src/contracts/value.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const strip of [false, true]) test(`mapfile NUL suffix fits a bounded expansion budget (strip=${strip})`, async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/rows", new TextEncoder().encode(`ok\0${"x".repeat(500_000)}\nnext\n`));
  const result = await shell.exec(`{ mapfile -n1 ${strip ? "-t" : ""} rows; mapfile -t following; args "\${rows[@]}" "\${following[@]}"; } </rows`, {
    limits: { maxExpansionBytes: 100_000 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["ok","next"]');
});

test("mapfile scratch allocation stays constant as the discarded NUL suffix grows", async context => {
  const NativeBytes = Uint8Array;
  let allocated = 0;
  context.mock.method(globalThis, "Uint8Array", new Proxy(NativeBytes, {
    construct(target, args, receiver) {
      if (typeof args[0] === "number") allocated += args[0];
      return Reflect.construct(target, args, receiver);
    },
  }));
  const samples: { allocated: number; reserved: number }[] = [];
  for (const length of [2048, 500_000]) {
    const bytes = new TextEncoder().encode(`ok\0${"x".repeat(length)}\nnext\n`);
    const budget = new Budget(defaultLimits);
    const allocation = budget.values.scope();
    const input = new ShellInput({ async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < bytes.length; offset += 4096) yield bytes.subarray(offset, offset + 4096);
    } }, budget);
    try {
      allocated = 0;
      const first = await input.mapfileRecord(10, true, allocation);
      assert.equal(first.present, true);
      assert.equal(Buffer.from(shellValueBytes(first.value)).toString(), "ok");
      samples.push({ allocated, reserved: budget.values.usage.bytes });
      const next = await input.mapfileRecord(10, true, allocation);
      assert.equal(next.present, true);
      assert.equal(Buffer.from(shellValueBytes(next.value)).toString(), "next");
      assert.deepEqual(await input.mapfileRecord(10, true, allocation), { value: "", present: false });
    } finally {
      await input.close();
      allocation.close();
      budget.close();
      budget.values.close();
    }
  }
  assert.deepEqual(samples[1], samples[0]);
});

test("mapfile counts discarded NUL suffix bytes against the record limit", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/rows", new TextEncoder().encode(`ok\0${"x".repeat(4096)}\n`));
  await assert.rejects(shell.exec("mapfile -t rows </rows", { limits: { maxOutputBytes: 4099 } }), {
    name: "ShellLimitError", limit: "maxOutputBytes",
  });
  const result = await shell.exec('mapfile -t rows </rows; args "${rows[@]}"', { limits: { maxOutputBytes: 4100 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '["ok"]');
});

test("mapfile cancellation remains responsive while discarding a NUL suffix", async () => {
  const controller = new AbortController();
  const budget = new Budget(defaultLimits, controller.signal);
  const allocation = budget.values.scope();
  const prefix = new TextEncoder().encode("ok\0");
  const suffix = new Uint8Array(8192).fill(120);
  let timer: ReturnType<typeof setImmediate> | undefined;
  const input = new ShellInput({ async *[Symbol.asyncIterator]() {
    yield prefix;
    timer = setImmediate(() => controller.abort(false));
    yield suffix;
  } }, budget);
  try {
    await assert.rejects(input.mapfileRecord(10, true, allocation), error => error === false);
  } finally {
    clearImmediate(timer);
    await input.close().catch(error => assert.equal(error, false));
    allocation.close();
    budget.close();
    budget.values.close();
  }
});

for (const strip of [false, true]) test(`mapfile preserves NUL delimiter semantics (strip=${strip})`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`mapfile -d '' ${strip ? "-t" : ""} rows; args "\${rows[@]}"`, { stdin: "first\0second\0" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["first","second"]');
});
