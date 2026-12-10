import { shellValueFromBytes } from "safe-bash-contracts/value";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPptxCommand, createPptxCommands, type PptxCommandEngine } from "./index.js";

test("pptx exposes a single factory and rejects argument overflow before invoking the engine", async () => {
  let invoked = false;
  const engine = { async execute() { invoked = true; return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() }; } };
  assert.equal(createPptxCommands({ engine }).length, 1);
  let guarded = false;
  const values = createCommandArguments(["é"], {
    assertOpen() {},
    reserve() {
      if (guarded) throw new Error("argument copied before admission");
      return { commit() {}, release() {} };
    }
  });
  guarded = true;
  const command = createPptxCommand({ engine, limits: { maxArgumentBytes: 1 } });
  await assert.rejects(Promise.resolve(command.execute({
    command: "pptx", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  })), (error: unknown) => error instanceof Error && 'code' in error && error.code === "EFBIG");
  assert.equal(invoked, false);
});

for (const maxArgumentBytes of [Infinity, 2]) test("pptx preserves raw arguments with one admitted copy", async () => {
  let copies = 0;
  let counting = false;
  const values = createCommandArguments([shellValueFromBytes(new Uint8Array([0xff, 0xfe]))], {
    assertOpen() {},
    reserve() {
      if (counting) copies++;
      return { commit() {}, release() {} };
    }
  });
  counting = true;
  const engine = { async execute(request: { args: readonly Uint8Array[] }) {
    assert.deepEqual(request.args, [new Uint8Array([0xff, 0xfe])]);
    return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
  } };
  const result = await createPptxCommand({ engine, limits: { maxArgumentBytes } }).execute({
    command: "pptx", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal
  });
  assert.equal(result.exitCode, 0);
  assert.equal(copies, 1);
});

test("pptx auto-creates missing --output-dir directories during publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work", { recursive: true });
  const engine = {
    async execute(request: { publishOutput?: (pub: any) => Promise<void> }) {
      await request.publishOutput!({
        outputPath: ".qa/media/part-000001.png",
        bytes: new Uint8Array([137, 80, 78, 71]),
        originalBytes: new Uint8Array(),
        inPlace: false,
        force: true,
        dryRun: true
      });
      await request.publishOutput!({
        outputPath: ".qa/media/part-000001.png",
        bytes: new Uint8Array([137, 80, 78, 71]),
        originalBytes: new Uint8Array(),
        inPlace: false,
        force: true,
        dryRun: false
      });
      return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
    }
  };
  const values = createCommandArguments(["images", "extract", "deck.pptx", "--output-dir", ".qa/media"]);
  const result = await createPptxCommand({ engine }).execute({
    command: "pptx",
    args: values.args,
    argumentValues: values,
    cwd: "/work",
    env: {},
    fs,
    stdin: toByteSource(""),
    stdout: { async write() {} },
    stderr: { async write() {} },
    signal: new AbortController().signal
  });
  assert.equal(result.exitCode, 0);
  const written = await readFuseFile(fs, "/work/.qa/media/part-000001.png");
  assert.deepEqual(written, new Uint8Array([137, 80, 78, 71]));
});

for (const directory of ["/work", "/work/missing/nested"]) test(`pptx rejects readonly publication preflight at ${directory}`, async () => {
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, "/work");
  const fs = createReadOnlyFuseFileSystem(owner);
  const engine: PptxCommandEngine = { async execute(request) {
    await request.publishOutput!({ outputPath: `${directory}/part.png`, bytes: Uint8Array.of(1),
      originalBytes: new Uint8Array(), inPlace: false, force: false, dryRun: true });
    return { exitCode: 0 };
  } };
  const values = createCommandArguments(["images", "extract", "deck.pptx", "--output-dir", directory]);
  await assert.rejects(Promise.resolve(createPptxCommand({ engine }).execute({
    command: "pptx", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  })), { code: "publication-unsupported" });
  assert.deepEqual(await readFuseDirectory(owner, "/work"), []);
});

for (const advertised of [false, undefined]) for (const dryRun of [false, true]) for (const directory of ["/work", "/work/missing/nested"]) {
  test(`pptx requires affirmative publication authority: ${advertised}, dryRun=${dryRun}, directory=${directory}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/work");
    const fs = memory, lookup = fs.lookup.bind(fs), getattr = fs.getattr.bind(fs);
    const withoutAuthority = (attr: Awaited<ReturnType<typeof getattr>>) => {
      const result = { ...attr };
      if (advertised === undefined) delete result.atomicPublication;
      else result.atomicPublication = advertised;
      return result;
    };
    fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: withoutAuthority(entry.attr) }; };
    fs.getattr = async (...args) => withoutAuthority(await getattr(...args));
    let publications = 0, directories = 0, chunks = 0;
    const mkdir = fs.mkdir!.bind(fs), publish = fs.publish!.bind(fs);
    fs.mkdir = async (...args) => { directories++; return mkdir(...args); };
    fs.publish = async (...args) => { publications++; return publish(...args); };
    const engine: PptxCommandEngine = { async execute(request) {
      await request.publishOutput!({ outputPath: `${directory}/part.png`,
        bytes: { async *[Symbol.asyncIterator]() { chunks++; yield Uint8Array.of(1); } },
        originalBytes: new Uint8Array(), inPlace: false, force: false, dryRun });
      return { exitCode: 0 };
    } };
    await assert.rejects(Promise.resolve(createPptxCommand({ engine }).execute({
      command: "pptx", args: ["images", "extract", "deck.pptx", "--output-dir", directory],
      cwd: "/work", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal,
    })), { code: "publication-unsupported" });
    assert.equal(publications, 0);
    assert.equal(directories, 0);
    assert.equal(chunks, 0);
    assert.deepEqual(await readFuseDirectory(memory, "/work"), []);
  });
}
