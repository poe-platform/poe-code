import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng } from "./png.js";
import { CsvTable } from "./csv.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

async function invoke(args: readonly string[], title = "Hello", options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), bytes = fixture(title);
  await writeFuseFile(fs, "/a.png", bytes);
  let stdout = "", stderr = "", reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { reads++; return read(...args); };
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const sourceReads = reads;
  assert.deepEqual(await readFuseFile(fs, "/a.png"), bytes);
  return { ...result, stdout, stderr, reads: sourceReads };
}

// ExifTool 13.59 -csvDelim STR: literal delimiters, with \t \n \r and \\ escapes.
for (const [delimiter, title, expected] of [
  [undefined, "Hello", "SourceFile,Title\na.png,Hello\n"],
  [";", "Hello", "SourceFile;Title\na.png;Hello\n"],
  [";", 'Hello; "world"', 'SourceFile;Title\na.png;"Hello; ""world"""\n'],
  [";", "Hello,world", "SourceFile;Title\na.png;Hello,world\n"],
  ["\\t", "Hello\tworld", 'SourceFile\tTitle\na.png\t"Hello\tworld"\n'],
  ["\\n", "Hello", "SourceFile\nTitle\na.png\nHello\n"],
  ["\\r", "Hello", "SourceFile\rTitle\na.png\rHello\n"],
  ["\\\\", "Hello\\world", 'SourceFile\\Title\na.png\\"Hello\\world"\n'],
  ["||", "Hello||world", 'SourceFile||Title\na.png||"Hello||world"\n'],
  ["-@", "Hello", "SourceFile-@Title\na.png-@Hello\n"],
  ["--", "Hello", "SourceFile--Title\na.png--Hello\n"],
  ["", "Hello", 'SourceFile"Title"\n"a.png""Hello"\n'],
  ["SourceFile", "Hello", "SourceFileSourceFileTitle\na.pngSourceFileHello\n"],
] as const) {
  test(`CSV delimiter ${JSON.stringify(delimiter)} with ${JSON.stringify(title)}`, async () => {
    const args = ["-csv", ...(delimiter === undefined ? [] : ["-CSVDELIM", delimiter]), "-Title", "a.png"];
    const result = await invoke(args, title);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    if (delimiter !== "-@") assert.equal(evalSyncExiftool(undefined, args, () => fixture(title)), expected);
  });
}

test("CSV rejects double quotes and missing delimiter before reading or writing", async () => {
  for (const args of [["-csv", "-csvDelim", 'a"b', "a.png"], ["-csv", "a.png", "-csvDelim"]]) {
    const result = await invoke(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.reads, 0);
    assert.match(result.stderr, /delimiter|Missing argument/);
  }
});

test("CSV delimiter SDK options preserve CLI output", async () => {
  const { args } = createExiftoolArguments({ files: ["a.png"], tags: ["Title"], format: "csv", csvDelimiter: ";" }, { signal: new AbortController().signal });
  assert.equal((await invoke(args)).stdout, "SourceFile;Title\na.png;Hello\n");
});

test("CSV delimiter retains finite resource bounds and abort reasons", async () => {
  const args = ["-csv", "-csvDelim", ";", "-Title", "a.png"];
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, "Hello", { limits }), /budget exceeded/);
  }
  const reason = new Error("cancel CSV");
  await assert.rejects(invoke(args, "Hello", undefined, AbortSignal.abort(reason)), error => error === reason);
});

test("CSV escaping and repeated delimiters reserve expanded output before rendering", () => {
  const resources = new Resources({ signal: new AbortController().signal, maxOutputBytes: 20 });
  const csv = new CsvTable(resources, false, ["Title"], ";;;;;;;;");
  csv.add("a.png", inspectPng(fixture('";"'), { signal: resources.signal }).tags.filter(tag => tag.name === "Title"));
  assert.throws(() => csv.render(), /output budget exceeded/);
});


test("CSV delimiter decoding and escaping stay within their own resource admissions", () => {
  const signal = new AbortController().signal;
  for (const limits of [{ maxWork: 8 }, { maxDecodedBytes: 3 }, { maxRetainedBytes: 39 }]) {
    assert.throws(() => new CsvTable(new Resources({ signal, ...limits }), false, [], "\\t"), /budget exceeded/);
  }
  const resources = new Resources({ signal });
  const table = new CsvTable(resources, false, ["Title"], ";");
  table.add("a.png", inspectPng(fixture('";"'), { signal }).tags.filter(tag => tag.name === "Title"));
  const expected = 'SourceFile;Title\na.png;""";"""\n';
  assert.equal(table.render(), expected);
  assert.equal(resources.usage.output, expected.length * 3);
  const controller = new AbortController();
  const cancelled = new CsvTable(new Resources({ signal: controller.signal }), false, [], ";");
  const reason = new Error("cancel render"); controller.abort(reason);
  assert.throws(() => cancelled.render(), error => error === reason);
});
