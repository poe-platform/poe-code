import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/language.json" with { type: "json" };

const files = new Map(Object.entries(recorded.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, names = [...files.keys()]) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", bytesRead = 0;
  try {
    for (const [index, bytes] of [...files.values()].entries()) await writeFuseFile(fs, "/" + names[index], bytes);
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
    const run = createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    let exitCode: number | undefined, error: unknown;
    try { ({ exitCode } = await run); } catch (reason) { error = reason; }
    const consumed = bytesRead;
    for (const [index, bytes] of [...files.values()].entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + names[index])), bytes);
    return { exitCode, stdout, stderr, error, bytesRead: consumed };
  } finally { await fs.destroy(); }
}

for (const { name, args, exitCode, stdout, stderr } of recorded.cases) {
  test(`JPEG language matches recorded ${recorded.reference}: ${name}`, async () => {
    const result = await invoke(args);
    assert.equal(result.error, undefined);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    assert.equal(result.bytesRead, files.get("image.jpg")!.length);
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), stdout);
  });
}

test("SDK language preserves values and short tag identifiers", async () => {
  const args = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], language: "fr" }, { signal: new AbortController().signal }).args;
  assert.equal((await invoke(args)).stdout, recorded.cases[0]!.stdout);
  const short = await invoke(["-s", ...args]);
  assert.equal(short.stdout, recorded.cases[1]!.stdout);
  const json = await invoke(["-j", "-l", ...args]);
  assert.equal(json.error, undefined);
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "image.jpg", ISO: { desc: "Sensibilité ISO", val: 100 }, Artist: { desc: "Artiste", val: "A & B <Blue>" } }]);
  const english = await invoke([...args.slice(0, -2), "-lang", "en", "image.jpg"]);
  assert.equal(english.stdout, recorded.cases[1]!.stdout);
});

test("missing and unsupported languages fail before file reads", async () => {
  for (const args of [["-lang"], ["-lang", "de", "image.jpg"]]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.bytesRead, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Missing argument|language not yet supported/);
  }
});

test("French labels retain exact cumulative UTF-8 output accounting", async () => {
  const names = ["café.jpg", "水.jpg"];
  const args = ["-lang", "fr", "-ISO", "-Artist", ...names];
  const normal = await invoke(args, undefined, names);
  assert.equal(normal.error, undefined);
  assert.equal(normal.exitCode, 0);
  assert.ok(normal.stdout.includes("Sensibilité ISO"));
  assert.ok(normal.stdout.includes("======== café.jpg\n"));
  let prefix = "";
  for (const line of normal.stdout.split("\n").slice(0, -1)) {
    const next = line + "\n";
    const result = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(prefix + next) - 1 } }, names);
    assert.match(String(result.error), /output.*exceeded/);
    assert.equal(result.stdout, prefix);
    assert.equal(result.stderr, "");
    prefix += next;
  }
  const exact = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(prefix) } }, names);
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, prefix);
});

test("language reads retain input, work and memory admission", async () => {
  const args = ["-lang", "fr", "-ISO", "image.jpg", "other.jpg"];
  const bytes = [...files.values()].reduce((sum, file) => sum + file.length, 0);
  const full = await invoke(args, { limits: { maxInputBytes: bytes } });
  assert.equal(full.error, undefined);
  assert.equal(full.bytesRead, bytes);
  const bounded = await invoke(args, { limits: { maxInputBytes: bytes - 1 } });
  assert.match(String(bounded.error), /input.*exceeded/);
  assert.equal(bounded.bytesRead, files.get("image.jpg")!.length);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }]) {
    const result = await invoke(args, { limits });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.bytesRead, 0);
    assert.equal(result.stdout, "");
  }
});

test("French output and UTF-8 diagnostics share one output quota", async () => {
  const args = ["-lang", "fr", "-ISO", "image.jpg", "missing水.jpg"];
  const normal = await invoke(args);
  assert.equal(normal.error, undefined);
  assert.equal(normal.exitCode, 1);
  assert.equal(normal.stderr, "Error: File not found - missing水.jpg\n");
  const size = Buffer.byteLength(normal.stdout + normal.stderr);
  const exact = await invoke(args, { limits: { maxOutputBytes: size } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, normal.stdout);
  assert.equal(exact.stderr, normal.stderr);
  const short = await invoke(args, { limits: { maxOutputBytes: size - 1 } });
  assert.match(String(short.error), /output.*exceeded/);
});
