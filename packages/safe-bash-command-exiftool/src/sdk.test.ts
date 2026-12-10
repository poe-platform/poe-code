import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { getCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;

test("typed SDK admits numeric ImageWidth selectors", () => {
  const carrier = createExiftoolArguments({ files: ["image.png"], tags: ["ImageWidth"], numeric: true, style: "values" }, { signal });
  assert.deepEqual(carrier.args, ["-s3", "-n", "-ImageWidth", "--", "image.png"]);
});

test("typed SDK options create canonical argv and preserve literal operand authority", async () => {
  const carrier = createExiftoolArguments({ files: ["-Title=hostile", "-@"], tags: ["Title"], format: "json", quoteScalars: true, groupFamily: 4 }, { signal });
  assert.deepEqual(carrier.args, ["-j", "-api", "StructFormat=JSONQ", "-G4", "-Title", "--", "-Title=hostile", "-@"]);
  assert.equal(getCommandArguments({ args: carrier.args, argumentValues: carrier }), carrier);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-Title=hostile", fixture("1e999"));
  await writeFuseFile(fs, "/-@", fixture("FALSE"));
  let stdout = "", stderr = "";
  const context: CommandContext = { command: "exiftool", args: carrier.args, argumentValues: carrier, signal, fs: fs, cwd: "/", env: {},
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } };
  assert.equal((await createExiftoolCommand().execute(context)).exitCode, 0, stderr);
  assert.equal(stdout, '[{\n  "SourceFile": "-Title=hostile",\n  ":Title": "1e999"\n},\n{\n  "SourceFile": "-@",\n  ":Title": "FALSE"\n}]\n');
  assert.equal(stderr, "");
});

test("typed SDK assignments keep source order, deletions, and destination option values", () => {
  const carrier = createExiftoolArguments({ files: ["image.png"], assignments: [
    { name: "Title", operation: "set", value: "first" },
    { name: "Title", operation: "remove", value: "first" },
    { name: "Title", operation: "set", value: "" },
  ], overwrite: "in-place", destination: "-@" }, { signal });
  assert.deepEqual(carrier.args, ["-overwrite_original_in_place", "-o", "-@", "-Title=first", "-Title-=first", "-Title=", "--", "image.png"]);
});

test("typed SDK refuses option injection, unsupported combinations, cancellation and preallocation exhaustion", () => {
  for (const tag of ["config", "Title=x", "Title\u0000", "-Title", "Title#=x"]) {
    assert.throws(() => createExiftoolArguments({ files: ["image.png"], tags: [tag] }, { signal }));
    assert.throws(() => createExiftoolArguments({ files: ["image.png"], assignments: [{ name: tag, operation: "set", value: "x" }] }, { signal }));
  }
  assert.throws(() => createExiftoolArguments({ files: ["image.png"], format: "csv", tags: ["Title#"] }, { signal }), /ValueConv/);
  assert.throws(() => createExiftoolArguments({ files: ["image.png"], stay_open: true } as Parameters<typeof createExiftoolArguments>[0], { signal }), /Unsupported ExifTool SDK option/);
  assert.throws(() => createExiftoolArguments({ files: ["-"] , assignments: [{ name: "Title", operation: "set", value: "x" }] }, { signal }), /stdin/);
  assert.throws(() => createExiftoolArguments({ files: ["image.png"], assignments: [{ name: "Title", operation: "set", value: "x".repeat(1000) }] }, { signal, maxRetainedBytes: 4000 }), /retained budget/);
  assert.throws(() => createExiftoolArguments({ files: Array(4097).fill("image.png") }, { signal, maxArguments: 4096 }), /argument count/);
  const controller = new AbortController(); const reason = new Error("cancel SDK"); controller.abort(reason);
  assert.throws(() => createExiftoolArguments({ files: ["image.png"] }, { signal: controller.signal }), error => error === reason);
});

test("typed presentation options preserve CLI parity", () => {
  assert.deepEqual(createExiftoolArguments({ files: ["image.png"], tags: ["Title"], groupFamily: 1 }, { signal }).args,
    ["-G1", "-Title", "--", "image.png"]);
  for (const [format, flag] of [["xml", "-X"], ["tabular", "-T"]] as const) {
    assert.deepEqual(createExiftoolArguments({ files: ["image.png"], format }, { signal }).args, [flag, "--", "image.png"]);
  }
  assert.deepEqual(createExiftoolArguments({ files: ["image.png"], template: "$Title" }, { signal }).args,
    ["-p", "$Title", "--", "image.png"]);
  assert.throws(() => createExiftoolArguments({ files: ["image.png"], format: "xml", template: "$Title" }, { signal }), /Conflicting/);
});

test("typed SDK exposes explicit UTF-8 filename charset with bounded CLI admission", () => {
  const carrier = createExiftoolArguments({ files: ["café 水😀.png"], filenameCharset: "UTF8", tags: ["Title"] }, { signal });
  assert.deepEqual(carrier.args, ["-charset", "filename=UTF8", "-Title", "--", "café 水😀.png"]);
  assert.throws(() => createExiftoolArguments({ files: ["image.png"], filenameCharset: "Latin1" } as unknown as Parameters<typeof createExiftoolArguments>[0], { signal }), /UTF-8 filename charset/);
});

test("typed metadata copying preserves source value authority and write admission", () => {
  assert.deepEqual(createExiftoolArguments({ files: ["input.png"], tagsFromFile: "-@", tags: ["Title"], overwrite: "replace" }, { signal }).args,
    ["-overwrite_original", "-tagsFromFile", "-@", "-Title", "--", "input.png"]);
  for (const options of [
    { files: ["-"], tagsFromFile: "source.png" },
    { files: ["input.png"], tagsFromFile: "-" },
    { files: ["input.png"], tagsFromFile: "source.png", format: "csv" as const },
    { files: ["input.png"], tagsFromFile: "source.png", assignments: [{ name: "Title", operation: "set" as const, value: "new" }] },
  ]) assert.throws(() => createExiftoolArguments(options, { signal }));
});
