import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { getCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture, jpegFrameScan } from "../tests/fixtures.js";
import { parseArguments } from "./arguments.js";
import { inspectJpeg } from "./jpeg.js";
import { exiftoolLimits } from "./resources.js";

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
    { files: ["input.png"], tagsFromFile: "-" },
    { files: ["input.png"], tagsFromFile: "source.png", format: "csv" as const },
    { files: ["input.png"], tagsFromFile: "source.png", assignments: [{ name: "Title", operation: "set" as const, value: "new" }] },
  ]) assert.throws(() => createExiftoolArguments(options, { signal }));
});

test("typed SDK mixes numeric and print-converted JPEG assignments with CLI parity", async () => {
  const original = new Uint8Array([255, 216, ...jpegFrameScan]);
  let cliBytes: Uint8Array | undefined;
  for (const mode of ["cli", "sdk", "labels"] as const) {
    const carrier = mode === "cli" ? undefined : createExiftoolArguments({ files: ["a.jpg"], assignments: [
      { name: mode === "labels" ? "Orientation" : "Orientation#", operation: "set", value: mode === "labels" ? "Rotate 90 CW" : "6" },
      { name: "ResolutionUnit", operation: "set", value: "inches" },
    ] }, { signal });
    const args = carrier?.args ?? ["-Orientation#=6", "-ResolutionUnit=inches", "a.jpg"];
    if (mode === "sdk") {
      assert.ok(carrier);
      assert.deepEqual(args, ["-Orientation#=6", "-ResolutionUnit=inches", "--", "a.jpg"]);
      assert.equal(getCommandArguments({ args, argumentValues: carrier }), carrier);
      const invocation = parseArguments(args, exiftoolLimits);
      assert.equal(invocation.numeric, false);
      assert.deepEqual(invocation.assignments, [
        { name: "Orientation", operation: "set", value: "6", numeric: true },
        { name: "ResolutionUnit", operation: "set", value: "inches" },
      ]);
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a.jpg", original);
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args, ...(carrier ? { argumentValues: carrier } : {}), signal, fs, cwd: "/", env: {},
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const bytes = await readFuseFile(fs, "/a.jpg");
    const tags = inspectJpeg(bytes, { signal }).tags;
    assert.equal(tags.find(tag => tag.name === "Orientation")?.value, "6");
    assert.equal(tags.find(tag => tag.name === "ResolutionUnit")?.value, "2");
    assert.deepEqual(await readFuseFile(fs, "/a.jpg_original"), original);
    if (mode === "cli") cliBytes = bytes;
    else assert.deepEqual(bytes, cliBytes);
  }
});

test("qualified SDK assignments preserve argument and resource admission", () => {
  const options = { files: ["a.jpg"], assignments: [
    { name: "Orientation#", operation: "set" as const, value: "6" },
    { name: "ResolutionUnit", operation: "set" as const, value: "inches" },
  ] };
  const carrier = createExiftoolArguments(options, { signal, maxArguments: 4 });
  assert.equal(carrier.args.length, 4);
  assert.throws(() => createExiftoolArguments(options, { signal, maxArguments: 3 }), /argument count/);
  const decoded = carrier.args.reduce((sum, arg) => sum + arg.length * 2, 0);
  assert.deepEqual(createExiftoolArguments(options, { signal, maxDecodedBytes: decoded }).args, carrier.args);
  assert.throws(() => createExiftoolArguments(options, { signal, maxDecodedBytes: decoded - 1 }), /decoded budget/);
  assert.throws(() => createExiftoolArguments(options, { signal, maxRetainedBytes: 1000 }), /retained budget/);
  assert.throws(() => createExiftoolArguments(options, { signal, maxWork: 500 }), /work budget/);
  const reason = new Error("cancel qualified assignment");
  assert.throws(() => createExiftoolArguments(options, { signal: AbortSignal.abort(reason) }), error => error === reason);
});

test("typed SDK validates qualified assignment names before constructing their argv", () => {
  for (const name of ["Unknown#", "Orientation##", "#", "config#", "Orientation#=6", "Orientation+#", "Orientation\u0000#"]) {
    assert.throws(() => createExiftoolArguments({ files: ["a.jpg"], assignments: [{ name, operation: "set",
      get value(): string { throw new Error("assignment value accessed before name validation"); },
    }] }, { signal }), /option\/tag not yet supported/);
  }
});
