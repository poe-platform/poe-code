import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { sortTags } from "./presentation.js";
import { exiftoolLimits, Resources } from "./resources.js";
import type { MetadataTag } from "./png.js";
import { fixture } from "../tests/fixtures.js";

// ExifTool 13.59: -sort sorts descriptions (names with -s), while --sort
// restores input order. Explicit -G1 selectors sort across group boundaries.
const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));
async function invoke(flags: readonly string[], input: Uint8Array = png) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", input);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...flags, "a.png"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
  return { ...result, stdout, stderr };
}

test("selected tag sorting keeps values attached and preserves unsorted request order", async () => {
  const title = "Title                           : Hello\n", author = "Author                          : Ada\n";
  for (const [flags, expected] of [
    [["-s"], title + author],
    [["-s", "-sort"], author + title],
    [["-s", "-SORT", "--sort"], title + author],
    [["-s", "--sort", "-sort"], author + title],
  ] as const) {
    const args = [...flags, "-Title", "-Author"];
    assert.deepEqual(await invoke(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncExiftool(png, [...args, "-"]), expected);
  }
});

test("sorting remains stable for duplicate metadata values", async () => {
  const result = await invoke(["-sort", "-a", "-s3", "-Title"], fixture("first", "second", "third"));
  assert.deepEqual(result, { exitCode: 0, stdout: "first\nsecond\nthird\n", stderr: "" });
});

test("explicit grouped selectors sort by tag instead of group", async () => {
  const result = await invoke(["-G1", "-s2", "-sort", "-FileName", "-Title", "-Author"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "[PNG]           Author: Ada\n[System]        FileName: a.png\n[PNG]           Title: Hello\n", stderr: "" });
});

test("typed SDK exposes sorting and disabling sorting", async () => {
  for (const sort of [true, false]) {
    const { args } = createExiftoolArguments({ files: ["a.png"], tags: ["Title", "Author"], style: "values", sort }, { signal: new AbortController().signal });
    assert.ok(args.includes(sort ? "-sort" : "--sort"));
    assert.equal(evalSyncExiftool(undefined, args, () => png), sort ? "Ada\nHello\n" : "Hello\nAda\n");
  }
});

test("descriptions and tag names have distinct ordering, including JSON raw values", async () => {
  // Tiny TIFF IFD with ASCII Make/Model and SHORT Orientation=6, inside JPEG.
  const jpeg = new Uint8Array(Buffer.from("ffd8ffe1003a45786966000049492a000800000003000f010200030000006d6b000010010200030000006d64000012010300010000000600000000000000ffd9", "hex"));
  assert.equal(evalSyncExiftool(jpeg, ["-sort", "-Make", "-Model", "-"]), "Camera Model Name               : md\nMake                            : mk\n");
  assert.equal(evalSyncExiftool(jpeg, ["-sort", "-s2", "-Model", "-Make", "-"]), "Make: mk\nModel: md\n");
  const json = evalSyncExiftool(jpeg, ["-sort", "-j", "-l", "-Orientation", "-Model", "-Make", "-"]);
  assert.ok(json);
  const record = JSON.parse(json)[0];
  assert.deepEqual(Object.keys(record), ["SourceFile", "Make", "Model", "Orientation"]);
  assert.deepEqual(record.Orientation, { desc: "Orientation", val: "Rotate 90 CW", num: 6 });
});

const groupedTags: MetadataTag[] = [
  ["Title", "PNG"], ["Make", "IFD0"], ["Author", "PNG"], ["Model", "IFD0"],
].map(([name, group], index) => ({ name: name!, group: group!, index, instance: 0, offset: 0, rawName: name!, chunkType: "", raw: new Uint8Array(), value: String(index) }));

test("all-tag sorting preserves group encounter order and --sort disables grouping", () => {
  for (const [flags, indices] of [
    [["-G1", "-s", "-sort"], [2, 0, 1, 3]],
    [["-G1", "-sort"], [2, 0, 3, 1]],
    [["-G1"], [0, 2, 1, 3]],
    [["-G1", "--sort"], [0, 1, 2, 3]],
    [["-sort", "-s"], [2, 1, 3, 0]],
  ] as const) {
    const tags = [...groupedTags];
    sortTags(tags, parseArguments([...flags, "a.png"], exiftoolLimits), new Resources({ signal: new AbortController().signal }));
    assert.deepEqual(tags.map(tag => tag.index), indices);
  }
});

test("sorting admits retained references and key comparisons cumulatively and honors cancellation", () => {
  const invocation = parseArguments(["-sort", "-G1", "a.png"], exiftoolLimits);
  const signal = new AbortController().signal;
  const resources = new Resources({ signal });
  sortTags([...groupedTags], invocation, resources);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: resources.usage[kind] });
    bounded.admit(kind, 1);
    const tags = [...groupedTags];
    assert.throws(() => sortTags(tags, invocation, bounded), /budget exceeded/);
    assert.deepEqual(tags, groupedTags);
  }
  const controller = new AbortController();
  const cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel sorting");
  controller.abort(reason);
  assert.throws(() => sortTags([...groupedTags], invocation, cancelled), error => error === reason);
});
