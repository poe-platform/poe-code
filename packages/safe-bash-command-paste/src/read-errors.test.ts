import { resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, shellValueFromBytes, toByteSource, type ByteSource, type CommandContext, type ShellValue } from "safe-bash-contracts";
import { createPasteCommand } from "./index.js";

async function fixture(args: ShellValue[], stdin: ByteSource, separator = "\n") {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/A", new TextEncoder().encode(`1${separator}2${separator}`));
 await writeFuseFile(fs, "/B", new TextEncoder().encode(`x${separator}`));
 const values = createCommandArguments(args);
 const output = { stdout: "", stderr: "" };
 const context: CommandContext = {
  command: "paste", args: values.args, argumentValues: values, cwd: "/", env: {}, fs, stdin,
  stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 };
 return { context, output };
}

for (const separator of ["\n", "\0"]) {
 for (const code of ["EISDIR", "EIO"] as const) {
  for (const [args, expected] of [
   [["-", "A"], `\t1${separator}\t2${separator}`],
   [["A", "-"], `1\t${separator}2\t${separator}`],
   [["-s", "A", "-", "B"], `1\t2${separator}${separator}x${separator}`],
  ] as const) {
   test(`paste continues after ${code} reading stdin: ${JSON.stringify(args)}, separator ${JSON.stringify(separator)}`, async () => {
    const stdin = { [Symbol.asyncIterator]() { return { async next() { throw new FsError(code); } }; } };
    const { context, output } = await fixture([...(separator === "\0" ? ["-z"] : []), ...args], stdin, separator);
    const result = await createPasteCommand().execute(context);
    assert.equal(result.exitCode, 1);
    assert.equal(output.stdout, expected);
    assert.equal(output.stderr, `paste: -: ${code === "EIO" ? "Input/output error" : "Is a directory"}\n`);
   });
  }
 }
}

for (const serial of [false, true]) {
 // GNU coreutils 9.5 paste.c reports read failures with quotef(operand) and strerror.
 test(`paste identifies each failing operand with GNU quoting, serial=${serial}`, async t => {
  const raw = shellValueFromBytes(Uint8Array.of(255));
  const { context, output } = await fixture([...(serial ? ["-s"] : []), "bad file", raw, "-", "-"], {
   [Symbol.asyncIterator]() { return { async next() { throw new FsError("EISDIR"); } }; },
  });
  await writeFuseFile(context.fs, "/bad file", new TextEncoder().encode("first\n"));
  const lookup = context.fs.lookup;
  t.mock.method(context.fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) =>
   lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("B") : name, options));
  t.mock.method(context.fs, "read", async () => { throw new FsError("EIO"); });
  const result = await createPasteCommand().execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(output.stdout, serial ? "\n\n\n\n" : "");
  assert.equal(output.stderr, "paste: 'bad file': Input/output error\npaste: ''$'\\377': Input/output error\npaste: -: Is a directory\n");
 });
 test(`paste continues after a named stream read error, serial=${serial}`, async () => {
  const { context, output } = await fixture([...(serial ? ["-s"] : []), "A", "B"], toByteSource(""));
  const source = await resolveFusePath(context.fs, "/A");
  await source.forget();
  const read = context.fs.read.bind(context.fs);
  const release = context.fs.release.bind(context.fs);
  let closed = false;
  const handles = new Set();
  context.fs.read = async (...args) => {
   if ((await context.fs.getattr(args[0], args[1])).ino !== source.attr.ino) return read(...args);
   handles.add(args[1]);
   if (args[2] === 0n) return new TextEncoder().encode("partial");
   throw new FsError("EIO");
  };
  context.fs.release = async (...args) => {
   await release(...args);
   if (handles.has(args[1])) closed = true;
  };
  const result = await createPasteCommand().execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(output.stdout, serial ? "partial\nx\n" : "partial\tx\n");
  assert.equal(output.stderr, "paste: A: Input/output error\n");
  assert.equal(closed, true);
 });
 for (const partial of [false, true]) {
  test(`paste retains records before a read error, serial=${serial}, partial=${partial}`, async () => {
   const stdin = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode(partial ? "a\nb" : "a\nb\n");
    throw new FsError("EIO");
   } };
   const { context, output } = await fixture(serial ? ["-s", "-", "B"] : ["-", "A"], stdin);
   const result = await createPasteCommand().execute(context);
   assert.equal(result.exitCode, 1);
   assert.equal(output.stdout, serial ? "a\tb\nx\n" : "a\t1\nb\t2\n");
   assert.equal(output.stderr, "paste: -: Input/output error\n");
  });
 }
 test(`paste handles a failed shared stdin only once, serial=${serial}`, async () => {
  let reads = 0;
  const stdin = { [Symbol.asyncIterator]() { return { async next() { reads++; throw new FsError("EIO"); } }; } };
  const { context, output } = await fixture([...(serial ? ["-s"] : []), "-", "A", "-"], stdin);
  const result = await createPasteCommand().execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(output.stdout, serial ? "\n1\t2\n\n" : "\t1\t\n\t2\t\n");
  assert.equal(output.stderr, "paste: -: Input/output error\n");
  assert.equal(reads, 1);
 });
 test(`paste preserves cancellation during an input read, serial=${serial}`, async () => {
  const controller = new AbortController();
  const reason = new Error("cancel paste");
  const stdin = { [Symbol.asyncIterator]() { return { async next() { controller.abort(reason); throw reason; } }; } };
  const { context, output } = await fixture([...(serial ? ["-s"] : []), "-", "A"], stdin);
  await assert.rejects(async () => createPasteCommand().execute({ ...context, signal: controller.signal }), error => error === reason);
  assert.deepEqual(output, { stdout: "", stderr: "" });
 });
 test(`paste stops on output failure while advancing a reader, serial=${serial}`, async () => {
  const stdin = { async *[Symbol.asyncIterator]() {
   yield new TextEncoder().encode("a\nb\nc\n");
   yield new TextEncoder().encode("d\n");
  } };
  const { context, output } = await fixture([...(serial ? ["-s"] : []), "-", "A"], stdin);
  let writes = 0;
  const result = await createPasteCommand().execute({ ...context, stdout: { async write() {
   if (++writes === 2) throw new FsError("EIO", { message: "output write failed" });
  } } });
  assert.equal(result.exitCode, 1);
  assert.equal(writes, 2);
  assert.ok(output.stderr.includes("output write failed"), output.stderr);
 });
 for (const limits of [{ maxInputBytes: 1 }, { maxRecordBytes: 1 }, { maxSteps: 1 }]) {
  test(`paste stops on reader limits, serial=${serial}, ${JSON.stringify(limits)}`, async () => {
   const { context, output } = await fixture([...(serial ? ["-s"] : []), "-", "B"], toByteSource("abc\n"));
   const result = await createPasteCommand({ limits }).execute(context);
   assert.equal(result.exitCode, 1);
   assert.equal(output.stdout, "");
   assert.ok(output.stderr.includes("limit exceeded"), output.stderr);
  });
 }
}
