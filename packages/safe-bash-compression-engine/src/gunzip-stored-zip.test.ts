import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { FsError, withInputByteBudget, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { gunzipMembers } from "./gunzip.js";
import { parseOptions } from "./options.js";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { DecodedBudget } from "./stream.js";

// GNU gzip 1.13 accepts this first-entry stream without a central directory.
const fixture = Buffer.from("504b0304140000000000000000008b9ed9d301000000010000000000000041", "hex");
function stored(payload: Uint8Array): Buffer {
  const header = Buffer.from(fixture.subarray(0, 30));
  header.writeUInt32LE(crc32(payload), 14);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt32LE(payload.length, 22);
  return Buffer.concat([header, payload]);
}

async function* fragments(bytes: Uint8Array, stride: number): ByteSource {
  for (let offset = 0; offset < bytes.length; offset += stride) yield bytes.subarray(offset, offset + stride);
}

for (const flag of ["-dc", "-t"]) test(`gzip ${flag} validates stored ZIP entries across chunk boundaries`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const badCrc = Buffer.from(fixture); badCrc[14] = badCrc[14]! ^ 1;
  const badSize = Buffer.from(fixture); badSize.writeUInt32LE(2, 18);
  const encrypted = Buffer.from(fixture); encrypted.writeUInt16LE(1, 6);
  const cases = [
    { bytes: fixture, output: "A" },
    { bytes: stored(new Uint8Array()), output: "" },
    { bytes: badCrc, error: "incorrect data check (CRC)" },
    { bytes: badSize, error: "incorrect length check" },
    { bytes: fixture.subarray(0, 30), error: "unexpected end of file" },
    { bytes: encrypted, error: "encrypted ZIP entry is unsupported" },
  ];
  for (const { bytes, output, error } of cases) for (const stride of [1, bytes.length]) {
    const chunks: Uint8Array[] = [];
    let closed = 0;
    const context: CommandContext = {
      command: "gzip", args: [flag], cwd: "/", env: {}, fs,
      stdin: (async function* () { try { yield* fragments(bytes, stride); } finally { closed++; } })(),
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write() { assert.fail("unexpected stderr"); } }, signal: new AbortController().signal,
    };
    const options = parseOptions("gzip", context.args);
    const [plan] = await planOperands(context, options);
    const budget = new DecodedBudget();
    const running = runOperand(context, plan!, options, budget);
    if (error) await assert.rejects(running, { message: error });
    else {
      assert.equal(await running, false);
      assert.equal(Buffer.concat(chunks).toString(), flag === "-t" ? "" : output);
      assert.equal(budget.size, output!.length);
    }
    if (flag === "-t") assert.equal(chunks.length, 0);
    assert.equal(closed, 1);
  }
});

for (const flag of ["-dc", "-t"]) for (const limit of ["input", "decoded", "memory"] as const) {
  test(`gzip ${flag} admits stored ZIP ${limit} bytes before publication`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error(`${limit} budget denied`);
    let closed = 0;
    const context: CommandContext = {
      command: "gzip", args: [flag], cwd: "/", env: {}, fs,
      stdin: (async function* () { try { yield fixture; } finally { closed++; } })(),
      stdout: { async write() { assert.fail("published without admission"); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
      ...(limit === "input" ? { inputBudget: { maxBytes: 30, check(total: number) { if (total > 30) throw reason; } } } : {}),
      ...(limit === "memory" ? { memoryBudget: { reserve() { throw reason; } } } : {}),
    };
    const budget = new DecodedBudget(limit === "decoded" ? 0 : Infinity);
    const execute = withInputByteBudget(async scoped => {
      const options = parseOptions("gzip", scoped.args);
      const [plan] = await planOperands(scoped, options);
      await runOperand(scoped, plan!, options, budget);
      return { exitCode: 0 };
    });
    await assert.rejects(execute(context), error => limit === "decoded"
      ? error instanceof FsError && error.code === "EFBIG" : error === reason);
    assert.equal(closed, 1);
  });
}

test("stored ZIP payloads use bounded views and retain source ownership until return", async () => {
  const bytes = stored(new Uint8Array(3 * 65536).fill(65));
  let closed = 0, live = 0;
  const source = (async function* () { try { yield bytes; } finally { closed++; } })();
  const output = gunzipMembers(source, new AbortController().signal, false, () => assert.fail("warning"), undefined, {
    reserve(size) {
      assert.ok(size <= 65536, "no whole-entry allocation");
      live += size;
      return () => { live -= size; };
    },
  });
  for await (const chunk of output) {
    assert.equal(chunk.length, 65536);
    assert.equal(chunk.buffer, bytes.buffer);
    assert.equal(closed, 0);
    break;
  }
  assert.equal(closed, 1);
  assert.equal(live, 0);
});

test("stored ZIP streams every window and leaves trailing records outside the payload", async () => {
  const payload = new Uint8Array(3 * 65536 + 1).fill(65);
  const bytes = Buffer.concat([stored(payload), Buffer.from("504b0102", "hex")]);
  let size = 0;
  for await (const chunk of gunzipMembers(fragments(bytes, bytes.length), new AbortController().signal, false, () => assert.fail("warning"))) {
    assert.ok(chunk.length <= 65536);
    assert.ok(chunk.every(byte => byte === 65));
    size += chunk.length;
  }
  assert.equal(size, payload.length);
});

for (const outcome of ["source", "abort"] as const) test(`stored ZIP preserves ${outcome} failure and closes its source once`, async () => {
  const controller = new AbortController(), reason = new Error(outcome);
  let closed = 0;
  const source = (async function* () {
    try {
      yield stored(new Uint8Array(65537).fill(65)).subarray(0, 31);
      if (outcome === "source") throw reason;
      controller.abort(reason);
      yield Uint8Array.of(65);
    } finally { closed++; }
  })();
  await assert.rejects(async () => {
    for await (const chunk of gunzipMembers(source, controller.signal, false, () => {})) assert.equal(chunk.length, 1);
  }, error => error === reason);
  assert.equal(closed, 1);
});

test("stored ZIP yields to cancellation while copying a large source chunk", async () => {
  const bytes = stored(new Uint8Array(3 * 65536).fill(65));
  const controller = new AbortController(), reason = new Error("cancel copy");
  let size = 0, closed = 0;
  const source = (async function* () { try { yield bytes; } finally { closed++; } })();
  const timer = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(async () => {
      for await (const chunk of gunzipMembers(source, controller.signal, false, () => {})) size += chunk.length;
    }, error => error === reason);
    assert.ok(size <= 65536);
    assert.equal(closed, 1);
  } finally { clearImmediate(timer); }
});
