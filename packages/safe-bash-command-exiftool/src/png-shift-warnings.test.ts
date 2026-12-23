import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { editPng } from "./png.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";
import cases from "./fixtures/png-shift-warnings.json" with { type: "json" };

// Recorded ExifTool 13.59 observations; reference tools never run in this suite.
const signal = new AbortController().signal;
async function invoke(input: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", input);
  let stdout = "", stderr = "", retained = 0;
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    });
    return { ...result, stdout, stderr, fs };
  } finally { assert.equal(retained, 0, "all retained storage is released"); }
}

for (const entry of cases) test(`PNG shift diagnostics match recorded ${entry.name}`, async () => {
  const input = Buffer.from(entry.input, "hex");
  const result = await invoke(input, entry.args);
  assert.equal(result.exitCode, entry.code);
  assert.equal(result.stdout, entry.stdout);
  assert.equal(result.stderr, entry.stderr);
  assert.equal(Buffer.from(await readFuseFile(result.fs, "/image.png")).toString("hex"), entry.image);
  if (entry.backup === null) await assert.rejects(readFuseFile(result.fs, "/image.png_original"), { code: "ENOENT" });
  else assert.equal(Buffer.from(await readFuseFile(result.fs, "/image.png_original")).toString("hex"), entry.backup);
  const value = entry.args[0]!.slice("-Title+=".length);
  assert.equal(Buffer.from(editPng(input, [{ name: "Title", operation: "add", value }], { signal })).toString("hex"), entry.image);
});

test("PNG shifts warn once per tag even when several values are nonnumeric", async () => {
  const result = await invoke(fixture("keep", "1/2", "10"), ["-Title+=2", "image.png"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "Warning: Can't shift Title (not a number) - image.png\n");
});

test("PNG shift warnings respect SDK quiet levels and synchronous fallback before any writes", async () => {
  const entry = cases.find(entry => entry.name === "mixed/+=2")!;
  const input = Buffer.from(entry.input, "hex");
  for (const quiet of [0, 1, 2] as const) {
    const { args } = createExiftoolArguments({ files: ["image.png"], quiet,
      assignments: [{ name: "Title", operation: "add", value: "2" }],
    }, { signal });
    const result = await invoke(input, args);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, quiet ? "" : entry.stdout);
    assert.equal(result.stderr, quiet < 2 ? entry.stderr : "");
    const files = new Map<string, Uint8Array>([["image.png", input]]);
    const output = evalSyncExiftool(undefined, args, path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; });
    assert.equal(output, quiet < 2 ? undefined : "");
    assert.equal(files.size, quiet < 2 ? 1 : 2);
    assert.equal(Buffer.from(files.get("image.png")!).toString("hex"), quiet < 2 ? entry.input : entry.image);
  }
});

test("PNG shift warnings obey output budgets and suppressed warnings allocate no output", async () => {
  const entry = cases.find(entry => entry.name === "fraction/+=2")!;
  const input = Buffer.from(entry.input, "hex");
  const options = { limits: { maxOutputBytes: input.length } };
  await assert.rejects(invoke(input, ["-q", ...entry.args], options), /output budget exceeded/);
  const quiet = await invoke(input, ["-q", "-q", ...entry.args], options);
  assert.equal(quiet.exitCode, 0);
  assert.equal(quiet.stdout, "");
  assert.equal(quiet.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(quiet.fs, "/image.png")), input);
  await assert.rejects(readFuseFile(quiet.fs, "/image.png_original"), { code: "ENOENT" });
});
