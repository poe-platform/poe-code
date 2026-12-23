import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/text-out.json" with { type: "json" };

const files = Object.entries(recorded.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")] as const);

async function invoke(args: readonly string[], existing: Record<string, string> = {}, options?: ExiftoolCommandOptions,
  hooks: { signal?: AbortSignal; memoryBudget?: CommandContext["memoryBudget"]; published?: () => void } = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", exitCode: number | undefined, error: unknown;
  try {
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    for (const [name, value] of Object.entries(existing)) await writeFuseFile(fs, "/" + name, new TextEncoder().encode(value));
    const publish = fs.publish!.bind(fs);
    fs.publish = async (...args) => { const entry = await publish(...args); hooks.published?.(); return entry; };
    try {
      ({ exitCode } = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
        signal: hooks.signal ?? new AbortController().signal, ...(hooks.memoryBudget ? { memoryBudget: hooks.memoryBudget } : {}), stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
    } catch (reason) { error = reason; }
    for (const [name, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), bytes);
    const outputs: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (!Object.hasOwn(recorded.files, name)) outputs[name] = new TextDecoder().decode(await readFuseFile(fs, "/" + name));
    }
    return { exitCode, stdout, stderr, outputs, error };
  } finally { await fs.destroy(); }
}

for (const { name, args, existing, exitCode, stdout, stderr, outputs } of recorded.cases) {
  test(`text reports match recorded ${recorded.reference}: ${name}`, async () => {
    assert.deepEqual(await invoke(args, existing), { exitCode, stdout, stderr, outputs, error: undefined });
  });
}

test("text report SDK options use the file-capable execution path", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO"], style: "values", textOut: "txt" }, { signal: new AbortController().signal });
  assert.deepEqual((await invoke(args)).outputs, { "image.txt": "100\n" });
  assert.equal(evalSyncExiftool(undefined, args), undefined);
});

test("text reports count cumulative file bytes and summary bytes before publication", async () => {
  const args = ["-w", "txt", "-s3", "-ISO", "image.jpg", "other.jpg"];
  const exact = await invoke(["-q", ...args], {}, { limits: { maxOutputBytes: 8 } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, "");
  assert.deepEqual(exact.outputs, { "image.txt": "100\n", "other.txt": "200\n" });
  const bounded = await invoke(["-q", ...args], {}, { limits: { maxOutputBytes: 7 } });
  assert.match(String(bounded.error), /output.*exceeded/);
  assert.deepEqual(bounded.outputs, { "image.txt": "100\n" });
  const refused = await invoke(args, {}, { limits: { maxOutputBytes: 3 } });
  assert.match(String(refused.error), /output.*exceeded/);
  assert.deepEqual(refused.outputs, {});
  assert.equal(refused.stdout, "");
  const summary = "    2 image files read\n    2 output files created\n";
  const withSummary = await invoke(args, {}, { limits: { maxOutputBytes: 8 + Buffer.byteLength(summary) } });
  assert.equal(withSummary.error, undefined);
  assert.equal(withSummary.stdout, summary);
});

test("existing report conflicts preserve bytes and allow later files", async () => {
  const result = await invoke(["-w", "txt", "-s3", "-ISO", "image.jpg", "other.jpg"], { "image.txt": "previous\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "Output file image.txt already exists for image.jpg\n");
  assert.equal(result.stdout, "    1 image files read\n    1 files could not be read\n    1 output files created\n");
  assert.deepEqual(result.outputs, { "image.txt": "previous\n", "other.txt": "200\n" });
  const collision = await invoke(["-w", "%f.%e", "-s3", "-ISO", "image.jpg"]);
  assert.equal(collision.exitCode, 1);
  assert.deepEqual(collision.outputs, {});
});

test("text reports respect work, retained memory and input limits", async () => {
  const args = ["-w", "txt", "-s3", "-ISO", "image.jpg"];
  for (const limit of ["maxWork", "maxRetainedBytes", "maxInputBytes"] as const) {
    const result = await invoke(args, {}, { limits: { [limit]: 1 } });
    assert.match(String(result.error), /budget exceeded/);
    assert.deepEqual(result.outputs, {});
  }
  let retained = 0, peak = 0;
  const memoryBudget = { reserve(bytes: number) {
    retained += bytes; peak = Math.max(peak, retained);
    return () => { retained -= bytes; };
  } };
  assert.equal((await invoke(["-q", ...args], {}, undefined, { memoryBudget })).error, undefined);
  assert.equal(retained, 0);
  const reason = new Error("report memory refused");
  const result = await invoke(["-q", ...args], {}, undefined, { memoryBudget: { reserve(bytes) {
    if (retained + bytes > peak - 1) throw reason;
    return memoryBudget.reserve(bytes);
  } } });
  assert.equal(result.error, reason);
  assert.deepEqual(result.outputs, {});
  assert.equal(retained, 0);
});

test("cancellation after one report prevents publishing the next file", async () => {
  const controller = new AbortController();
  const reason = new Error("stop after first report");
  let published = 0;
  const result = await invoke(["-w", "txt", "-s3", "-ISO", "image.jpg", "other.jpg"], {}, undefined, {
    signal: controller.signal, published() { published++; controller.abort(reason); },
  });
  assert.equal(result.error, reason);
  assert.equal(published, 1);
  assert.deepEqual(result.outputs, { "image.txt": "100\n" });
  assert.equal(result.stdout, "");
});

test("unsupported report modes and missing formats fail without modifying files", async () => {
  for (const args of [["-w"], ["-w", ""], ["-w", "txt", "-j", "image.jpg"], ["-w", "txt", "-ISO=200", "image.jpg"]]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.outputs, {});
  }
});
