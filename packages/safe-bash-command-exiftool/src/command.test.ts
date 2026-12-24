import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import type { ByteSink } from "safe-bash-contracts/io";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { fixture, adobeApp14, jpegFrameScan, jpegRemovableMetadata } from "../tests/fixtures.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { editJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import pngJsonScalars from "./fixtures/png-json-scalars.json" with { type: "json" };
import { createExiftoolArguments } from "./sdk.js";

test("PNG Title JSON matches recorded ExifTool 13.59 scalar controls", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from(pngJsonScalars.inputPngBase64, "base64");
  for (const { value, outputs } of pngJsonScalars.cases) {
    await writeFuseFile(fs, "/input.png", original);
    const write = await invoke(["-overwrite_original", "-Title=" + value, "input.png"], fs);
    assert.equal(write.exitCode, 0, write.stderr);
    for (const [index, mode] of pngJsonScalars.modes.entries()) {
      const result = await invoke(["-j", ...mode, "-Title", "input.png"], fs);
      assert.deepEqual(result, { exitCode: 0, stdout: outputs[index], stderr: "" }, JSON.stringify({ value, mode }));
    }
  }
});

test("SDK JSON scalar controls share synchronous rendering while inspection retains text", () => {
  const input = fixture("123");
  for (const [quoteScalars, expected] of [[false, 123], [true, "123"]] as const) {
    const { args } = createExiftoolArguments({ files: ["input.png"], tags: ["Title"], format: "json", quoteScalars }, { signal: new AbortController().signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!), [{ SourceFile: "input.png", Title: expected }]);
  }
  assert.equal(inspectPng(input, { signal: new AbortController().signal }).tags.find(tag => tag.name === "Title")!.value, "123");
});

test("short, grouped, XML, literal template and tabular extraction", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");
  await writeFuseFile(fs, "/input.png", bytes);
  for (const [args, expected] of [
    [["-s2", "-Title"], "Title: Hello\n"],
    [["-G1", "-s", "-Title"], "[PNG]           Title                           : Hello\n"],
    [["-p", "$Title"], "Hello\n"],
    [["-T", "-Title", "-Description", "-MissingTag"], "Hello\tWorld\t-\n"],
  ] as const) {
    const result = await invoke([...args, "input.png"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  const xml = await invoke(["-X", "-Title", "input.png"], fs);
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.equal(xml.stdout, "<?xml version='1.0' encoding='UTF-8'?>\n<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\n\n<rdf:Description rdf:about='input.png'\n  xmlns:et='http://ns.exiftool.org/1.0/' et:toolkit='Image::ExifTool 13.59'\n  xmlns:PNG='http://ns.exiftool.org/PNG/PNG/1.0/'>\n <PNG:Title>Hello</PNG:Title>\n</rdf:Description>\n</rdf:RDF>\n");
  assert.deepEqual(await readFuseFile(fs, "/input.png"), new Uint8Array(bytes));
});

test("presentation escapes XML and refuses executable templates before writes", async () => {
  const fs = createMemoryFuseFileSystem(); const bytes = fixture("<&'\"");
  await writeFuseFile(fs, "/image.png", bytes);
  const xml = await invoke(["-X", "-Title", "image.png"], fs);
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.ok(xml.stdout.includes("<PNG:Title>&lt;&amp;&apos;&quot;</PNG:Title>"));
  for (const template of ["${Title;system('bad')}", "$Unknown", "${Title}"]) {
    const result = await invoke(["-p", template, "-Title=new", "image.png"], fs);
    assert.equal(result.exitCode, 1);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
});

test("numeric ImageWidth reads the issue PNG without modifying virtual files", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");
  await writeFuseFile(fs, "/input.png", original);
  const result = await invoke(["-n", "-s3", "-ImageWidth", "input.png"], fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "1\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/input.png"), new Uint8Array(original));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.png"]);
});

test("snapshot reads preserve the completed original backup when concurrent growth refuses publication", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = fixture("old"), argumentsBytes = new TextEncoder().encode("-Title\nimage.png\n");
  await writeFuseFile(fs, "/image.png", original);
  await writeFuseFile(fs, "/args", argumentsBytes);
  const read = fs.read.bind(fs);
  let grown = false;
  fs.read = async (...args) => {
    if (!grown) { grown = true; await writeFuseFile(fs, "/image.png", new Uint8Array([0]), { flag: 'a' }); }
    return read(...args);
  };
  const result = await invoke(["-Title=new", "image.png"], fs);
  assert.equal(grown, true);
  assert.deepEqual(result, {
    exitCode: 1,
    stdout: "    0 image files updated\n    1 files weren't updated due to errors\n",
    stderr: "Error: EAGAIN: resource temporarily unavailable, publish - image.png\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/image.png"), new Uint8Array([...original, 0]));
  assert.deepEqual(await readFuseFile(fs, "/image.png_original"), original);
  assert.deepEqual(await readFuseFile(fs, "/args"), argumentsBytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["args", "image.png", "image.png_original"]);
});

test("argument-file snapshot reads ignore concurrent growth without creating a backup", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = fixture("old"), argumentsBytes = new TextEncoder().encode("-Title\nimage.png\n");
  await writeFuseFile(fs, "/image.png", original);
  await writeFuseFile(fs, "/args", argumentsBytes);
  const read = fs.read.bind(fs);
  let grown = false;
  fs.read = async (...args) => {
    if (!grown) { grown = true; await writeFuseFile(fs, "/args", new Uint8Array([0]), { flag: 'a' }); }
    return read(...args);
  };
  const result = await invoke(["-@", "args"], fs);
  assert.equal(grown, true);
  assert.deepEqual(result, { exitCode: 0, stdout: "Title                           : old\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  assert.deepEqual(await readFuseFile(fs, "/args"), new Uint8Array([...argumentsBytes, 0]));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["args", "image.png"]);
});

test("conditional publication refuses a concurrently replaced source and cleans staging", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old"));
  const replacement = fixture("concurrent");
  const core = fs, publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    await removeFusePath(fs, "/image.png");
    await writeFuseFile(fs, "/image.png", replacement);
    return publish(...args);
  };
  const result = await invoke(["-overwrite_original", "-Title=new", "image.png"], fs);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), replacement);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("exclusive destinations refuse same-file, hardlink and symlink aliases", async () => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old");
  await writeFuseFile(fs, "/image.png", original);
  await linkFusePath(fs, "/image.png", "/hard.png");
  await symlinkFusePath(fs, "/image.png", "/soft.png");
  for (const destination of ["./image.png", "hard.png", "soft.png"]) {
    const result = await invoke(["-o", destination, "-Title=new", "image.png"], fs);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  }
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["hard.png", "image.png", "soft.png"]);
});

test("rebound directory symlink refuses publication without deleting either target", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/first"); await mkdirFusePath(fs, "/second");
  const first = fixture("first"), second = fixture("second");
  await writeFuseFile(fs, "/first/image.png", first); await writeFuseFile(fs, "/second/image.png", second);
  await symlinkFusePath(fs, "/first", "/alias");
  const core = fs, publish = core.publish!.bind(core);
  core.publish = async (...args) => {
    await removeFusePath(fs, "/alias"); await symlinkFusePath(fs, "/second", "/alias");
    return publish(...args);
  };
  const result = await invoke(["-overwrite_original", "-Title=new", "/alias/image.png"], fs);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/first/image.png"), first);
  assert.deepEqual(await readFuseFile(fs, "/second/image.png"), second);
  assert.deepEqual((await readFuseDirectory(fs, "/first")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
  assert.deepEqual((await readFuseDirectory(fs, "/second")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("streamed output is partial on later quota failure, JSON remains un-emitted", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("first", "second"));
  for (const format of ["-s3", "-j"]) {
    const fragments: Uint8Array[] = [];
    await assert.rejects(invoke([format, "-a", "-Title", "image.png"], fs,
      new AbortController().signal, { async write(bytes) { fragments.push(new Uint8Array(bytes)); } },
      { limits: { maxOutputBytes: 12 } }), /output (budget|bytes exceeded)/);
    assert.equal(Buffer.concat(fragments).toString(), format === "-s3" ? "first\n" : "");
  }
});

test("failed retained publication cleanup escapes ordinary command success", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old"));
  const core = fs, publish = core.publish!.bind(core), forget = core.forget.bind(core);
  let published = false;
  core.publish = async (...args) => { const result = await publish(...args); published = true; return result; };
  core.forget = async (...args) => { await forget(...args); if (published) throw new Error("cleanup failed"); };
  await assert.rejects(invoke(["-overwrite_original", "-Title=new", "image.png"], fs), /invocation and cleanup failed/);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

async function invoke(args: readonly ShellValue[], fs: import("@poe-code/safe-fs/core").FuseFileSystem = createMemoryFuseFileSystem(), signal = new AbortController().signal, stdoutOverride?: ByteSink, options?: ExiftoolCommandOptions, stdin: CommandContext["stdin"] = (async function* () {})()) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const carrier = createCommandArguments(args);
  const context: CommandContext = {
    command: "exiftool", args: carrier.args, argumentValues: carrier,
    fs, signal, cwd: "/", env: {}, stdin,
    stdout: stdoutOverride ?? { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  const result = await createExiftoolCommand(options).execute(context);
  for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test("VFS argument files expand in place with BOM, CSTR, nesting and last assignment", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old"));
  await writeFuseFile(fs, "/nested.args", new TextEncoder().encode("-Title = first\n"));
  await writeFuseFile(fs, "/write.args", new TextEncoder().encode("\uFEFF# comment\r\n-@\nnested.args\n#[CSTR]-Title=next\\nline\nimage.png\n"));
  const result = await invoke(["-@", "write.args", "-Title=last"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await invoke(["-s3", "-Title", "image.png"], fs)).stdout, "last\n");
  assert.equal((await invoke(["-s3", "-Title", "-@", "write.args"], fs)).exitCode, 0);
  assert.equal((await invoke(["-b", "-Title", "image.png"], fs)).stdout, "next\nline");
});

test("argument files refuse cycles, stdin, config and symlinks before publication", async () => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old"); await writeFuseFile(fs, "/image.png", original);
  await writeFuseFile(fs, "/cycle.args", new TextEncoder().encode("-@\ncycle.args\n"));
  await writeFuseFile(fs, "/config.args", new TextEncoder().encode("-config\n\n-Title=x\nimage.png\n"));
  await symlinkFusePath(fs, "/config.args", "/link.args");
  for (const file of ["cycle.args", "config.args", "link.args", "-"]) {
    const result = await invoke(["-@", file], fs);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  await assert.rejects(statFusePath(fs, "/image.png_original", { followFinal: false }), { code: "ENOENT" });
});

test("argument-file resource exhaustion escapes and cancellation finalizes producers", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/args", new TextEncoder().encode("-s3\n-Title\nimage.png\n"));
  await assert.rejects(invoke(["-@", "args"], fs, new AbortController().signal, undefined, { limits: { maxInputBytes: 1 } }), /input budget/);
  const controller = new AbortController(); const reason = new Error("cancel args"); let finalized = false;
  const core = fs, release = core.release.bind(core);
  core.read = async () => { controller.abort(reason); return new TextEncoder().encode("-s3\n"); };
  core.release = async (...args) => { await release(...args); finalized = true; };
  await assert.rejects(invoke(["-@", "args"], fs, controller.signal), error => error === reason);
  assert.equal(finalized, true);
});

test("argument-file authority preserves option values and literal -- filenames", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old"));
  const created = await invoke(["-o", "-@", "-Title=new", "image.png"], fs);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal((await invoke(["-b", "-Title", "--", "-@"], fs)).stdout, "new");
  await writeFuseFile(fs, "/literal.args", new TextEncoder().encode("--\n-@\n"));
  assert.equal((await invoke(["-b", "-Title", "-@", "literal.args"], fs)).stdout, "new");
});

test("argument files reject malformed UTF-8 and excessive depth without image acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/invalid.args", new Uint8Array([255]));
  const invalid = await invoke(["-@", "invalid.args"], fs);
  assert.equal(invalid.exitCode, 1); assert.match(invalid.stderr, /UTF-8 argument files/);
  for (let index = 0; index < 17; index++) await writeFuseFile(fs, "/depth" + index, new TextEncoder().encode("-@\ndepth" + (index + 1) + "\n"));
  const deep = await invoke(["-@", "depth0"], fs, new AbortController().signal, undefined, { limits: { maxArgfileDepth: 16 } });
  assert.equal(deep.exitCode, 1); assert.match(deep.stderr, /nesting limit/);
  await writeFuseFile(fs, "/large.args", new TextEncoder().encode("-Title\n".repeat(4097)));
  const many = await invoke(["-@", "large.args"], fs, new AbortController().signal, undefined, { limits: { maxArguments: 4096 } });
  assert.equal(many.exitCode, 1); assert.match(many.stderr, /argument count/);
});

test("argument-file path normalization scratch is admitted before VFS acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); let acquired = false;
  fs.lookup = async () => { acquired = true; throw new Error("unexpected acquisition"); };
  await assert.rejects(invoke(["-@", "/".repeat(1000)], fs, new AbortController().signal, undefined,
    { limits: { maxRetainedBytes: 6000 } }), /retained budget/);
  assert.equal(acquired, false);
});

test("operand path scratch is admitted before VFS acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); let acquired = false;
  fs.lookup = async () => { acquired = true; throw new Error("unexpected acquisition"); };
  await assert.rejects(invoke(["/".repeat(1000)], fs, new AbortController().signal, undefined,
    { limits: { maxRetainedBytes: 6000 } }), /retained budget/);
  assert.equal(acquired, false);
});

test("destination path scratch is admitted before backup or staging acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old");
  await writeFuseFile(fs, "/image.png", original);
  await assert.rejects(invoke(["-Title=new", "-o", "/".repeat(5000), "image.png"], fs,
    new AbortController().signal, undefined, { limits: { maxRetainedBytes: 100000 } }), /retained budget/);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("argument-file streamed fragments are owned before producer reuse", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old"));
  const contents = new TextEncoder().encode("-Title=new\nimage.png\n"); await writeFuseFile(fs, "/args", contents);
  const core = fs, target = await core.lookup(core.root, new TextEncoder().encode("args"));
  const read = core.read.bind(core), release = core.release.bind(core), reused = new Uint8Array(3); let finalized = false;
  core.read = async (ino, fh, offset, maximum, options) => {
    if (ino !== target.ino) return read(ino, fh, offset, maximum, options);
    const bytes = await read(ino, fh, offset, Math.min(maximum, 3), options);
    reused.set(bytes); return reused.subarray(0, bytes.length);
  };
  core.release = async (...args) => { await release(...args); if (args[0] === target.ino) { reused.fill(0); finalized = true; } };
  const result = await invoke(["-@", "args"], fs);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(finalized, true);
  assert.equal((await invoke(["-b", "-Title", "image.png"], fs)).stdout, "new");
});

test("command uses native duplicate winner, -a, -s3, -b, JSON and JSONQ", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("first", "1e999"));
  assert.equal((await invoke(["-s3", "-Title", "image.png"], fs)).stdout, "1e999\n");
  assert.equal((await invoke(["-a", "-s3", "-Title", "image.png"], fs)).stdout, "first\n1e999\n");
  assert.equal((await invoke(["-b", "-Title", "image.png"], fs)).stdout, "1e999");
  assert.equal((await invoke(["-j", "-Title", "image.png"], fs)).stdout, '[{\n  "SourceFile": "image.png",\n  "Title": 1e999\n}]\n');
  assert.equal((await invoke(["-j", "-api", "StructFormat=JSONQ", "-Title", "image.png"], fs)).stdout, '[{\n  "SourceFile": "image.png",\n  "Title": "1e999"\n}]\n');
});

test("default backup is byte exact and pre-existing backup stays intact", async (t) => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old"); await writeFuseFile(fs, "/image.png", original);
  const before = await resolveFusePath(fs, "/image.png");
  t.after(() => before.forget());
  const result = await invoke(["-Title=new", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.deepEqual(await readFuseFile(fs, "/image.png_original"), original);
  const after = await resolveFusePath(fs, "/image.png");
  t.after(() => after.forget());
  assert.notEqual(after.ino, before.ino);
  const backup = await readFuseFile(fs, "/image.png_original");
  assert.equal((await invoke(["-Title=again", "image.png"], fs)).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/image.png_original"), backup);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["image.png", "image.png_original"]);
});

test("UTF-8 and timestamp writes share CLI/SDK publication and converted binary output", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = fixture("old");
  await writeFuseFile(fs, "/image.png", original);
  const result = await invoke(["-Title=café 水😀", "-ModifyDate=2024-02-29T12:34:56.789+05:30", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/image.png_original"), original);
  assert.equal((await invoke(["-b", "-ModifyDate", "image.png"], fs)).stdout, "2024:02:29 12:34:56");
  assert.equal((await invoke(["-n", "-s3", "-ModifyDate#", "image.png"], fs)).stdout, "2024:02:29 12:34:56\n");
  assert.equal((await invoke(["-s3", "-Title", "image.png"], fs)).stdout, "café 水😀\n");
});

test("invalid timestamps preserve input and create no backup or staging", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = fixture("old");
  await writeFuseFile(fs, "/image.png", original);
  const result = await invoke(["-Title=new", "-ModifyDate=now", "image.png"], fs);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("binary text output retains ValueConv UTF-8 while SDK raw bytes stay stored Latin-1", async () => {
  const fs = createMemoryFuseFileSystem();
  const base = fixture();
  const data = new Uint8Array([84, 105, 116, 108, 101, 0, 99, 97, 102, 233]);
  await writeFuseFile(fs, "/image.png", new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("tEXt", data), base.subarray(33)])));
  assert.equal((await invoke(["-b", "-Title", "image.png"], fs)).stdout, "café");
});

test("overwrite in place preserves inode and hardlink alias, replacement has separate control", async (t) => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("old")); await linkFusePath(fs, "/image.png", "/alias.png");
  const before = await resolveFusePath(fs, "/image.png");
  t.after(() => before.forget());
  const result = await invoke(["-overwrite_original_in_place", "-Title=new", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const after = await resolveFusePath(fs, "/image.png");
  t.after(() => after.forget());
  assert.equal(after.ino, before.ino);
  assert.deepEqual(await readFuseFile(fs, "/alias.png"), await readFuseFile(fs, "/image.png"));
  assert.equal((await invoke(["-s3", "-Title", "alias.png"], fs)).stdout, "new\n");
});

test("-o creates exclusively, preserves source, refuses collision without mutation", async () => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old"); await writeFuseFile(fs, "/image.png", original);
  const result = await invoke(["-o", "copy.png", "-Title=new", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "    1 image files created\n");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  const destination = await readFuseFile(fs, "/copy.png");
  assert.equal((await invoke(["-o", "copy.png", "-Title=other", "image.png"], fs)).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/copy.png"), destination);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
});

test("unsupported eval/config, Office writers, malformed PDFs and unknown flags are explicit errors", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/doc.docx", new Uint8Array([80,75,3,4]));
  const doc = await invoke(["-Title=x", "doc.docx"], fs);
  assert.equal(doc.exitCode, 1); assert.match(doc.stderr, /Writing of DOCX files is not yet supported/);
  for (const args of [["-if", "1", "doc.docx"], ["-config", "evil.pm", "doc.docx"], ["-invented", "doc.docx"]]) {
    assert.equal((await invoke(args, fs)).exitCode, 1);
  }
  await writeFuseFile(fs, "/doc.pdf", new TextEncoder().encode("%PDF-1.7"));
  const pdf = await invoke(["-all=", "doc.pdf"], fs);
  assert.equal(pdf.exitCode, 1); assert.match(pdf.stderr, /catalog|root/i);
});

test("non-matching scalar removal does not create a backup or replace identity", async (t) => {
  const fs = createMemoryFuseFileSystem(); const bytes = fixture("old"); await writeFuseFile(fs, "/image.png", bytes);
  const before = await resolveFusePath(fs, "/image.png");
  t.after(() => before.forget());
  const result = await invoke(["-Title-=absent", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    0 image files updated\n    1 image files unchanged\n");
  const after = await resolveFusePath(fs, "/image.png");
  t.after(() => after.forget());
  assert.equal(after.ino, before.ino);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("malformed standalone XMP reports an error instead of successful extraction", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/doc.xmp", new TextEncoder().encode("<x:xmpmeta/>"));
  const result = await invoke(["-Title", "doc.xmp"], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /Invalid XML/);
});

test("unrecognized formats fail instead of reporting a successful filesystem-only catalog", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode("unrecognized metadata container");
  await writeFuseFile(fs, "/unknown.bin", bytes);
  const result = await invoke(["-j", "unknown.bin"], fs);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "[]\n");
  assert.equal(result.stderr, "Error: Format reader not yet supported - unknown.bin\n");
  assert.deepEqual(await readFuseFile(fs, "/unknown.bin"), bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["unknown.bin"]);
});

test("TIFF reads and edits preserve image offsets, pixels and the original backup in either byte order", async () => {
  for (const little of [true, false]) {
    const fs = createMemoryFuseFileSystem();
    // A one-pixel uncompressed grayscale TIFF with an inline Artist value.
    const bytes = new Uint8Array(136), view = new DataView(bytes.buffer);
    bytes.set(little ? [73, 73] : [77, 77]);
    view.setUint16(2, 42, little); view.setUint32(4, 8, little);
    const entries = [[256, 4, 1], [257, 4, 1], [258, 3, 8], [259, 3, 1], [262, 3, 1], [273, 4, 135], [277, 3, 1], [278, 4, 1], [279, 4, 1], [315, 2, 0]];
    view.setUint16(8, entries.length, little);
    for (const [index, [id, type, value]] of entries.entries()) {
      const offset = 10 + index * 12;
      view.setUint16(offset, id!, little); view.setUint16(offset + 2, type!, little);
      view.setUint32(offset + 4, type === 2 ? 4 : 1, little);
      if (type === 2) bytes.set([79, 108, 100, 0], offset + 8);
      else if (type === 3) view.setUint16(offset + 8, value!, little);
      else view.setUint32(offset + 8, value!, little);
    }
    bytes[135] = 127;
    await writeFuseFile(fs, "/image.tif", bytes);
    const read = await invoke(["-s3", "-FileType", "-ImageWidth", "-Artist", "image.tif"], fs);
    assert.deepEqual(read, { exitCode: 0, stdout: "TIFF\n1\nOld\n", stderr: "" });
    const write = await invoke(["-Artist=New photographer", "image.tif"], fs);
    assert.equal(write.exitCode, 0, write.stderr);
    assert.equal((await invoke(["-s3", "-Artist", "-ImageWidth", "image.tif"], fs)).stdout, "New photographer\n1\n");
    assert.deepEqual(await readFuseFile(fs, "/image.tif_original"), bytes);
    const edited = await readFuseFile(fs, "/image.tif");
    assert.deepEqual(edited.subarray(8, bytes.length), bytes.subarray(8));
  }
});

test("standalone XMP reads namespace-aware properties and edits without losing unrelated metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:z="urn:private" z:keep="yes"><d:title><r:Alt><r:li xml:lang="x-default">Old &amp; title</r:li></r:Alt></d:title><z:opaque>retained</z:opaque></r:Description></r:RDF></x:xmpmeta><?xpacket end="w"?>');
  await writeFuseFile(fs, "/sidecar.xmp", bytes);
  assert.deepEqual(await invoke(["-s3", "-FileType", "-Title", "sidecar.xmp"], fs), { exitCode: 0, stdout: "XMP\nOld & title\n", stderr: "" });
  const write = await invoke(["-Title=New <title>", "sidecar.xmp"], fs);
  assert.equal(write.exitCode, 0, write.stderr);
  assert.equal((await invoke(["-s3", "-Title", "sidecar.xmp"], fs)).stdout, "New <title>\n");
  const edited = new TextDecoder().decode(await readFuseFile(fs, "/sidecar.xmp"));
  assert.ok(edited.includes('z:keep="yes"'));
  assert.ok(edited.includes('<z:opaque>retained</z:opaque>'));
  assert.deepEqual(await readFuseFile(fs, "/sidecar.xmp_original"), bytes);
  assert.equal((await invoke(["-Title=", "-overwrite_original", "sidecar.xmp"], fs)).exitCode, 0);
  assert.equal((await invoke(["-s3", "-Title", "sidecar.xmp"], fs)).stdout, "");
});

test("TIFF and XMP errors and budgets fail before publication, and XMP tags copy to PNG", async () => {
  const fs = createMemoryFuseFileSystem();
  const xmp = new TextEncoder().encode('<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/" d:title="Sidecar title"/></r:RDF>');
  const tiff = new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  await writeFuseFile(fs, "/sidecar.xmp", xmp);
  await writeFuseFile(fs, "/image.tif", tiff);
  await writeFuseFile(fs, "/image.png", fixture("old"));
  const copy = await invoke(["-tagsFromFile", "sidecar.xmp", "-Title", "image.png"], fs);
  assert.equal(copy.exitCode, 0, copy.stderr);
  assert.equal((await invoke(["-s3", "-Title", "image.png"], fs)).stdout, "Sidecar title\n");
  for (const [file, bytes, assignment] of [["sidecar.xmp", xmp, "-Title=new"], ["image.tif", tiff, "-Artist=new"]] as const) {
    await assert.rejects(invoke([assignment, file], fs, new AbortController().signal, undefined, { limits: { maxOutputBytes: 1 } }), /output budget/);
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
    await assert.rejects(statFusePath(fs, "/" + file + "_original"), { code: "ENOENT" });
    const unsupported = await invoke(["-all=", file], fs);
    assert.equal(unsupported.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
  }
  const invalid = await invoke(["-Title=bad\u0001value", "sidecar.xmp"], fs);
  assert.equal(invalid.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/sidecar.xmp"), xmp);
});

test("publication failure preserves input, cleans owned staging, and is not suppressed", async () => {
  const fs = createMemoryFuseFileSystem(); const input = fixture("old"); await writeFuseFile(fs, "/image.png", input);
  fs.publish = async () => { throw new Error("injected publication failure"); };
  const result = await invoke(["-overwrite_original", "-Title=new", "image.png"], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /injected publication failure/);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("cancellation after staging cleans resources before invocation settles", async () => {
  const fs = createMemoryFuseFileSystem(); const input = fixture("old"); await writeFuseFile(fs, "/image.png", input);
  const controller = new AbortController(); const reason = new Error("cancel staging");
  const core = fs, publish = core.publish!.bind(core);
  core.publish = async (...args) => { controller.abort(reason); return publish(...args); };
  await assert.rejects(invoke(["-overwrite_original", "-Title=new", "image.png"], fs, controller.signal), error => error === reason);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("invocation cancellation awaits enrolled cooperative stdout writes", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("value"));
  const controller = new AbortController(), consumer = new AbortController();
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const write = async (): Promise<void> => { entered(); await blocked; };
  const sink: ByteSink = { write, ownedOutput: { write, consumerClosed: consumer.signal } };
  const reason = new Error("stop output");
  let settled = false;
  const result = invoke(["-s3", "-Title", "image.png"], fs, controller.signal, sink);
  void result.then(() => { settled = true; }, () => { settled = true; });
  await started; controller.abort(reason);
  await new Promise<void>(resolve => setImmediate(resolve));
  const settledBeforeRelease = settled;
  release();
  await assert.rejects(result, error => error === reason);
  assert.equal(settledBeforeRelease, false);
});

test("unqualified byte argv charset is explicitly refused before VFS acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); let acquired = false;
  fs.lookup = async () => { acquired = true; throw new Error("must not acquire"); };
  const result = await invoke(["-Title", shellValueFromBytes(new Uint8Array([255]))], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /UTF-8 argv/); assert.equal(acquired, false);
});

test("VFS byte streaming owns reused fragments before producer advance/finalization", async () => {
  const fs = createMemoryFuseFileSystem(); const source = fixture("value"); await writeFuseFile(fs, "/image.png", source);
  let finalized = false;
  const core = fs, read = core.read.bind(core), release = core.release.bind(core), fragment = new Uint8Array(7);
  core.read = async (ino, fh, offset, maximum, options) => {
    const bytes = await read(ino, fh, offset, Math.min(7, maximum), options);
    fragment.set(bytes); return fragment.subarray(0, bytes.length);
  };
  core.release = async (...args) => { await release(...args); fragment.fill(0); finalized = true; };
  const result = await invoke(["-s3", "-Title", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "value\n"); assert.equal(finalized, true);
});

test("invalid scalar Title shift uses pinned warning and Nothing to do without publication", async () => {
  const fs = createMemoryFuseFileSystem(); const bytes = fixture("old"); await writeFuseFile(fs, "/image.png", bytes);
  const result = await invoke(["-Title+=extra", "image.png"], fs);
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.equal(result.stderr, "Warning: Shift value for XMP-xmp:Title is not a number\nNothing to do.\n");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.png"]);
});

test("unknown tag names cannot acquire inherited registry policy", async () => {
  const fs = createMemoryFuseFileSystem(); const bytes = fixture("old"); await writeFuseFile(fs, "/image.png", bytes);
  const result = await invoke(["-toString+=extra", "image.png"], fs);
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /Tag write not yet supported: toString/);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
});

test("JSON suppresses identical output tokens for repeated case-normalized selectors", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("first", "second"));
  const result = await invoke(["-j", "-a", "-Title", "-title", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '[{\n  "SourceFile": "image.png",\n  "Title": "second"\n}]\n');
});

test("selection algorithm work and matching-array retention are admitted before filtering", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture(...Array<string>(1000).fill("x")));
  const args = ["-s3", ...Array<string>(4000).fill("-Title"), "image.png"];
  await assert.rejects(invoke(args, fs, new AbortController().signal, undefined, { limits: { maxWork: 600000 } }), /work budget/);
  await assert.rejects(invoke(args, fs, new AbortController().signal, undefined, { limits: { maxWork: 100_000_000, maxRetainedBytes: 2_000_000 } }), /retained budget/);
});

test("JSON SourceFile provenance cannot be shadowed by a same-token stored keyword", async () => {
  const fs = createMemoryFuseFileSystem(); const base = fixture("value");
  const input = new Uint8Array(Buffer.concat([base.subarray(0,33), pngChunk("tEXt", new TextEncoder().encode("SourceFile\0untrusted")), base.subarray(33)]));
  await writeFuseFile(fs, "/image.png", input);
  const result = await invoke(["-j", "-ImageWidth", "-Title", "image.png"], fs);
  assert.equal(result.stdout, '[{\n  "SourceFile": "image.png",\n  "ImageWidth": 1,\n  "Title": "value"\n}]\n');
});

test("repeated text rendering shares cumulative algorithm work admission", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("x".repeat(256)));
  const args = ["-s3", ...Array<string>(4000).fill("-Title"), "image.png"];
  await assert.rejects(invoke(args, fs, new AbortController().signal, undefined, { limits: { maxWork: 300000 } }), /work budget/);
});

test("CSV buffers union headers, preserves stored controls and quotes fields without Printable", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("first", "a\0b\x01\x7f\n"));
  const base = fixture();
  await writeFuseFile(fs, "/b.png", new Uint8Array(Buffer.concat([base.subarray(0,33), pngChunk("tEXt", new TextEncoder().encode('Author\0 A,"B" \r\n')), base.subarray(33)])));
  const result = await invoke(["-csv", "-Title", "-Author", "a.png", "b.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'SourceFile,Title,Author\na.png,"a\0b\x01\x7f\n",\nb.png,," A,""B"" \r\n"\n');
  assert.equal(result.stderr, "    2 image files read\n");
  const forced = await invoke(["-csv", "-f", "-Title", "-Author", "a.png", "b.png"], fs);
  assert.equal(forced.stdout, 'SourceFile,Title,Author\na.png,"a\0b\x01\x7f\n",-\nb.png,-," A,""B"" \r\n"\n');
});

test("CSV omits never-found headers, suppresses repeated tokens and preserves repeated files", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("first", "last"));
  const result = await invoke(["-csv", "-a", "-Title", "-Title", "-Author", "a.png", "a.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "SourceFile,Title\na.png,last\na.png,last\n");
  assert.equal(result.stderr, "    2 image files read\n");
});

test("CSV union retention is cumulative and emits no partial table when admission fails", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("x".repeat(256)));
  const fragments: Uint8Array[] = [];
  const sink: ByteSink = { async write(bytes) { fragments.push(new Uint8Array(bytes)); } };
  await assert.rejects(invoke(["-csv", "-Title", ...Array<string>(32).fill("a.png")], fs,
    new AbortController().signal, sink, { limits: { maxRetainedBytes: 100_000 } }), /retained budget/);
  assert.equal(fragments.length, 0);
});

test("CSV accepts literal option-looking VFS filenames with trailing #", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/-image.png#", fixture("x"));
  const result = await invoke(["-csv", "-Title", "--", "-image.png#"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "SourceFile,Title\n-image.png#,x\n");
});

test("missing-placeholder rendering cannot bypass cumulative work admission", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("x"));
  const args = ["-f", "-s3", ...Array<string>(2000).fill("-Title"), ...Array<string>(2000).fill("-MissingTag"), "a.png"];
  await assert.rejects(invoke(args, fs, new AbortController().signal, undefined,
    { limits: { maxWork: 300_000 } }), /work budget/);
});

test("PNG write algorithm work accumulates across files within the invocation", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("x"));
  const args = [...Array<string>(32).fill("-Title-=" + "z".repeat(64)), ...Array<string>(20).fill("a.png")];
  await assert.rejects(invoke(args, fs, new AbortController().signal, undefined, { limits: { maxWork: 150_000 } }), /work budget/);
});

test("JSON -f includes explicit missing placeholders while default JSON omits them", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("x"));
  const absent = await invoke(["-j", "-MissingTag", "a.png"], fs);
  assert.equal(absent.stdout, '[{\n  "SourceFile": "a.png"\n}]\n');
  const forced = await invoke(["-j", "-f", "-MissingTag", "a.png"], fs);
  assert.equal(forced.stdout, '[{\n  "SourceFile": "a.png",\n  "MissingTag": "-"\n}]\n');
});

test("JSON -G4 exposes duplicate instances without colliding output tokens", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("first", "second", "1e999"));
  const result = await invoke(["-j", "-G4", "-Title", "-Title", "a.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '[{\n  "SourceFile": "a.png",\n  "Copy1:Title": "first",\n  "Copy2:Title": "second",\n  ":Title": 1e999\n}]\n');
  const missing = await invoke(["-j", "-G4", "-f", "-MissingTag", "a.png"], fs);
  assert.equal(missing.stdout, '[{\n  "SourceFile": "a.png",\n  ":MissingTag": "-"\n}]\n');
});

test("lowercase -g4 grouped JSON is independently refused rather than interpreted as -G4", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a.png", fixture("first", "second"));
  const result = await invoke(["-j", "-g4", "-Title", "a.png"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /not yet supported: -g4/);
  assert.equal(result.stdout, "");
});

test("shared cumulative output admission never changes per-file PNG extents", async () => {
  const fs = createMemoryFuseFileSystem(); const original = fixture("old");
  await writeFuseFile(fs, "/a.png", original); await writeFuseFile(fs, "/b.png", original);
  const result = await invoke(["-overwrite_original", "-Title=new", "a.png", "b.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), await readFuseFile(fs, "/b.png"));
  assert.equal((await invoke(["-s3", "-Title", "b.png"], fs)).stdout, "new\n");
});


for (const [extension, original, tag, edit] of [
  ["png", fixture("old"), "Title", editPng],
  ["jpg", new Uint8Array([255, 216, ...adobeApp14, ...jpegRemovableMetadata, ...jpegFrameScan]), "Artist", editJpeg],
] as const) {
  const assignments = [{ name: tag, operation: "set" as const, value: "Sun" }];
  const signal = new AbortController().signal;
  const edited = edit(original, assignments, { signal });
  const file = "image." + extension;

  test(extension + " direct editor admits serialized output exactly once", () => {
    const resources = new Resources({ signal, maxOutputBytes: edited.length });
    assert.deepEqual(edit(original, assignments, resources), edited);
    assert.equal(resources.usage.output, edited.length);
    assert.throws(() => edit(original, assignments, { signal, maxOutputBytes: edited.length - 1 }), /output budget exceeded/);
  });

  test(extension + " publication charges the edited image once and preserves short-budget input", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/" + file, original);
    const args = ["-overwrite_original", "-" + tag + "=Sun", file];
    await assert.rejects(invoke(args, fs, signal, undefined,
      { limits: { maxOutputBytes: edited.length - 1 } }), /output budget exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/" + file), original);
    const result = await invoke(args, fs, signal, undefined,
      { limits: { maxOutputBytes: edited.length + 78 } });
    assert.deepEqual(result, { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/" + file), edited);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });

  test(extension + " backup bytes are charged only when the backup is created", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/" + file, original);
    const args = ["-" + tag + "=Sun", file];
    await assert.rejects(invoke(args, fs, signal, undefined,
      { limits: { maxOutputBytes: edited.length + original.length - 1 } }), /output budget exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/" + file), original);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    for (const backupBytes of [original.length, 0]) {
      const result = await invoke(args, fs, signal, undefined,
        { limits: { maxOutputBytes: edited.length + backupBytes + 78 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/" + file), edited);
      assert.deepEqual(await readFuseFile(fs, "/" + file + "_original"), original);
    }
  });

  test(extension + " unedited copies still admit output before publication", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/" + file, original);
    const args = ["-q", "-o", "copy." + extension, file];
    await assert.rejects(invoke(args, fs, signal, undefined,
      { limits: { maxOutputBytes: original.length - 1 } }), /output budget exceeded/);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    const result = await invoke(args, fs, signal, undefined,
      { limits: { maxOutputBytes: original.length } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/copy." + extension), original);
  });

  test(extension + " cumulative output failure preserves earlier publication and the next original", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a." + extension, original);
    await writeFuseFile(fs, "/b." + extension, original);
    await assert.rejects(invoke(["-overwrite_original", "-" + tag + "=Sun", "a." + extension, "b." + extension], fs, signal, undefined,
      { limits: { maxOutputBytes: edited.length * 2 - 1 } }), /output budget exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/a." + extension), edited);
    assert.deepEqual(await readFuseFile(fs, "/b." + extension), original);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  });
}

test("stdin extraction owns reused byte fragments and never accesses the VFS", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.lookup = async () => { throw new Error("unexpected VFS access"); };
  const bytes = fixture("1e999");
  let finalized = false;
  const stdin = (async function* () {
    const buffer = new Uint8Array(7);
    try {
      for (let offset = 0; offset < bytes.length; offset += buffer.length) {
        const size = Math.min(buffer.length, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + size));
        yield buffer.subarray(0, size);
      }
    } finally { buffer.fill(0); finalized = true; }
  })();
  const result = await invoke(["-j", "-Title", "-"], fs, new AbortController().signal, undefined, undefined, stdin);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '[{\n  "SourceFile": "-",\n  "Title": 1e999\n}]\n');
  assert.equal(finalized, true);
});

test("stdin admission and cancellation finalize producers without partial output", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController(); const reason = new Error("cancel stdin"); let finalized = false;
    const stdin = (async function* () {
      try {
        if (cancel) controller.abort(reason);
        yield fixture("old");
      } finally { finalized = true; }
    })();
    await assert.rejects(invoke(["-b", "-Title", "-"], createMemoryFuseFileSystem(), controller.signal,
      undefined, { limits: { maxInputBytes: 1 } }, stdin), error => cancel ? error === reason : /input budget/.test(String(error)));
    assert.equal(finalized, true);
  }
});

test("repeated stdin operands fail before reading", async () => {
  let read = false;
  const stdin = (async function* () { read = true; yield fixture("old"); })();
  for (const args of [["-Title=new", "-", "-"], ["-Title", "-", "-"]]) {
    const result = await invoke(args, createMemoryFuseFileSystem(), new AbortController().signal, undefined, undefined, stdin);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /stdin/);
  }
  assert.equal(read, false);
});

test("repeated template expansion remains bounded before output", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.png", fixture("x".repeat(1000)));
  await assert.rejects(invoke(["-p", "$Title".repeat(100), "image.png"], fs, new AbortController().signal, undefined,
    { limits: { maxRetainedBytes: 150000 } }), /retained budget/);
});

test("explicit UTF-8 filename charset reads the issue fixture and Unicode VFS paths unchanged", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64"));
  for (const file of ["input.png", "café 水😀.png"]) {
    await writeFuseFile(fs, "/" + file, bytes);
    const before = await resolveFusePath(fs, "/" + file);
    t.after(() => before.forget());
    const result = await invoke(["-charset", "filename=UTF8", "-s3", "-Title", file], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Hello\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
    const after = await resolveFusePath(fs, "/" + file);
    t.after(() => after.forget());
    assert.equal(after.ino, before.ino);
  }
  await writeFuseFile(fs, "/args.txt", new TextEncoder().encode("-CHARSET\nFileName=utf8\n-s3\n-Title\ncafé 水😀.png\n"));
  const expanded = await invoke(["-@", "args.txt"], fs);
  assert.equal(expanded.exitCode, 0, expanded.stderr);
  assert.equal(expanded.stdout, "Hello\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["args.txt", "café 水😀.png", "input.png"]);
});

test("unsupported or missing filename charset is refused without expanding its value or acquiring input", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.lookup = async () => { throw new Error("unexpected VFS acquisition"); };
  for (const charset of ["filename=Latin1", "exif=UTF8", "-@", ""]) {
    const result = await invoke(["-charset", charset, "-Title=new", "input.png"], fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Only Latin\/UTF8 output and UTF-8 filename charsets are currently supported/);
  }
  const missing = await invoke(["-charset"], fs);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /Missing argument for -charset/);
});

test("tagsFromFile copies selected PNG metadata through normal publication", async () => {
  const fs = createMemoryFuseFileSystem();
  const target = fixture("old"); const source = fixture("first", "copied");
  await writeFuseFile(fs, "/input.png", target); await writeFuseFile(fs, "/second.png", source);
  const result = await invoke(["-tagsFromFile", "second.png", "-Title", "input.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.equal((await invoke(["-s3", "-Title", "input.png"], fs)).stdout, "copied\n");
  assert.deepEqual(await readFuseFile(fs, "/input.png_original"), target);
  assert.deepEqual(await readFuseFile(fs, "/second.png"), source);
});

test("tagsFromFile copies all admitted tags and can create a destination", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", fixture("old")); await writeFuseFile(fs, "/second.png", fixture("new"));
  const result = await invoke(["-tagsfromfile", "second.png", "-o", "copy.png", "input.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await invoke(["-s3", "-Title", "copy.png"], fs)).stdout, "new\n");
  assert.equal((await invoke(["-s3", "-Title", "input.png"], fs)).stdout, "old\n");
});

test("tagsFromFile failures and input exhaustion leave the target untouched", async () => {
  for (const source of ["missing.png", "bad.png"]) {
    const fs = createMemoryFuseFileSystem(); const target = fixture("old");
    await writeFuseFile(fs, "/input.png", target); await writeFuseFile(fs, "/bad.png", new Uint8Array([1, 2, 3]));
    const result = await invoke(["-tagsFromFile", source, "-Title", "input.png"], fs);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.png"), target);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  }
  const fs = createMemoryFuseFileSystem(); const target = fixture("old");
  await writeFuseFile(fs, "/input.png", target); await writeFuseFile(fs, "/second.png", fixture("new"));
  await assert.rejects(invoke(["-tagsFromFile", "second.png", "input.png"], fs, new AbortController().signal,
    undefined, { limits: { maxInputBytes: target.length } }), /input budget/);
  assert.deepEqual(await readFuseFile(fs, "/input.png"), target);
});

test("reported tagsFromFile command updates identical title and preserves description", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64"));
  await writeFuseFile(fs, "/input.png", bytes); await writeFuseFile(fs, "/second.png", bytes);
  const result = await invoke(["-tagsFromFile", "second.png", "-Title", "-overwrite_original", "input.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.equal((await invoke(["-s3", "-Description", "input.png"], fs)).stdout, "World\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.png", "second.png"]);
});

test("copy source option values stay literal during argument-file expansion", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-@", fixture("copied")); await writeFuseFile(fs, "/input.png", fixture("old"));
  const result = await invoke(["-tagsFromFile", "-@", "-Title", "-overwrite_original", "input.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await invoke(["-s3", "-Title", "input.png"], fs)).stdout, "copied\n");
});

test("omitted argument-file quotas admit deep nesting and many arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", fixture("old"));
  for (let index = 0; index < 20; index++) await writeFuseFile(fs, "/deep" + index, new TextEncoder().encode(index === 19 ? "-Title\nimage.png\n" : "-@\ndeep" + (index + 1) + "\n"));
  const deep = await invoke(["-@", "deep0"], fs);
  assert.equal(deep.exitCode, 0, deep.stderr);
  await writeFuseFile(fs, "/many.args", new TextEncoder().encode("-Title\n".repeat(4097) + "image.png\n"));
  const many = await invoke(["-@", "many.args"], fs);
  assert.equal(many.exitCode, 0, many.stderr);
});

test("PNG header metadata, Artist writes and all deletion", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", fixture());
  const read = await invoke(["-j", "image.png"], fs);
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout)[0], { SourceFile: "image.png", FileName: "image.png", Directory: ".", FileSize: "68 bytes", FileTypeExtension: "png", ImageWidth: 1, ImageHeight: 1, BitDepth: 8, ColorType: "Grayscale with Alpha", Compression: "Deflate/Inflate", Filter: "Adaptive", Interlace: "Noninterlaced", FileType: "PNG", MIMEType: "image/png", ImageSize: "1x1" });
  assert.equal((await invoke(["-Artist=Alice", "-Title=Test Title", "-overwrite_original", "image.png"], fs)).exitCode, 0);
  assert.equal((await invoke(["-s3", "-Artist", "image.png"], fs)).stdout, "Alice\n");
  assert.equal((await invoke(["-all=", "-overwrite_original", "image.png"], fs)).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), fixture());
});

test("JPEG reports BitsPerSample while PNG retains BitDepth", async () => {
  const { createExiftoolArguments } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  const jpeg = new Uint8Array([255,216,255,192,0,11,8,0,32,0,64,1,1,17,0,255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,217]);
  await writeFuseFile(fs, "/image.jpg", jpeg);
  await writeFuseFile(fs, "/image.png", fixture());
  for (const [file, tag] of [["image.jpg", "BitsPerSample"], ["image.png", "BitDepth"]] as const) {
    const selected = await invoke(["-j", "-s", "-BitDepth", "-BitsPerSample", file], fs);
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.deepEqual(JSON.parse(selected.stdout), [{ SourceFile: file, [tag]: 8 }]);
    const all = await invoke(["-j", file], fs);
    assert.equal(all.exitCode, 0, all.stderr);
    const metadata = JSON.parse(all.stdout)[0];
    assert.equal(metadata[tag], 8);
    assert.equal(Object.hasOwn(metadata, tag === "BitDepth" ? "BitsPerSample" : "BitDepth"), false);
    const { args } = createExiftoolArguments({ files: [file], tags: [tag], style: "values" }, { signal: new AbortController().signal });
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "8\n", stderr: "" });
  }
});

test("JPEG reads, EXIF writes, replacement and deletion preserve image segments", async () => {
  const fs = createMemoryFuseFileSystem();
  const jpeg = new Uint8Array([255,216,255,192,0,11,8,0,32,0,64,1,1,17,0,255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,217]);
  await writeFuseFile(fs, "/img.jpg", jpeg);
  for (const args of [["img.jpg"], ["-j", "img.jpg"]]) assert.equal((await invoke(args, fs)).exitCode, 0);
  const dimensions = await invoke(["-s3", "-ImageWidth", "-ImageHeight", "img.jpg"], fs);
  assert.equal(dimensions.stdout, "64\n32\n");
  for (const artist of ["Bob", "true"]) {
    const write = await invoke(["-Artist=" + artist, "-Copyright=2026", "-overwrite_original", "img.jpg"], fs);
    assert.equal(write.exitCode, 0, write.stderr);
    const read = await invoke(["-j", "img.jpg"], fs);
    assert.equal(JSON.parse(read.stdout)[0].Artist, artist === "true" ? true : artist);
    assert.equal(JSON.parse(read.stdout)[0].Copyright, 2026);
  }
  const clear = await invoke(["-all=", "-overwrite_original", "img.jpg"], fs);
  assert.equal(clear.exitCode, 0, clear.stderr);
  assert.deepEqual(await readFuseFile(fs, "/img.jpg"), jpeg);
});

test("cumulative short flags produce compact and values-only output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", fixture("Alice"));
  for (const [flags, expected] of [
    [["-s", "-s"], "Title: Alice\n"],
    [["-ss"], "Title: Alice\n"],
    [["-s", "-s", "-s"], "Alice\n"],
    [["-sss"], "Alice\n"],
    [["-ss", "-s"], "Alice\n"],
    [["-s2", "-s"], "Alice\n"],
    [["-S", "-s"], "Alice\n"],
    [["-s", "-s", "-s", "-s"], "Alice\n"],
  ] as const) {
    const result = await invoke([...flags, "-Title", "image.png"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

for (const directory of ["/", "/images/nested/"]) {
  for (const overwrite of [[], ["-overwrite_original"], ["-overwrite_original_in_place"]]) {
    test(`overlay metadata publication ${directory} ${overwrite.join(" ") || "backup"}`, async () => {
      const lower = createMemoryFuseFileSystem();
      await mkdirFusePath(lower, directory, { recursive: true });
      const path = directory + "image.png";
      const original = fixture("old");
      await writeFuseFile(lower, path, original);
      const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
      const result = await invoke([...overwrite, "-Title=new", path], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal((await invoke(["-s3", "-Title", path], fs)).stdout, "new\n");
      assert.deepEqual(await readFuseFile(lower, path), original);
      if (!overwrite.length) assert.deepEqual(await readFuseFile(fs, path + "_original"), original);
      assert.deepEqual((await readFuseDirectory(fs, directory)).map(entry => new TextDecoder().decode(entry.name)).sort(),
        overwrite.length ? ["image.png"] : ["image.png", "image.png_original"]);
    });
  }
}


test("system tags describe virtual paths, byte size and detected format", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = fixture("Alice");
  await mkdirFusePath(fs, "/images", { recursive: true });
  await writeFuseFile(fs, "/images/photo.bin", bytes);
  const tags = ["-FileName", "-Directory", "-FileSize", "-FileTypeExtension"];
  const result = await invoke(["-s3", ...tags, "images/photo.bin"], fs);
  assert.deepEqual(result, { exitCode: 0, stdout: `photo.bin\nimages\n${bytes.length} bytes\npng\n`, stderr: "" });
  const numeric = await invoke(["-j", "-n", ...tags, "/images/photo.bin"], fs);
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.deepEqual(JSON.parse(numeric.stdout), [{ SourceFile: "/images/photo.bin", FileName: "photo.bin", Directory: "/images", FileSize: bytes.length, FileTypeExtension: "PNG" }]);
  const qualified = await invoke(["-s3", "-FileSize#", "images/photo.bin"], fs);
  assert.equal(qualified.stdout, `${bytes.length}\n`);
});

test("FileSize matches native rounding for the checked-in sticker PNG", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = await readFile(new URL("../../safe-bash-command-imagemagick/src/fixtures/sticker.png", import.meta.url));
  assert.equal(bytes.length, 4023);
  await writeFuseFile(fs, "/sticker.png", bytes);
  for (const [args, expected] of [
    [["-FileSize"], "4.0 kB"],
    [["-n", "-FileSize"], 4023],
    [["-FileSize#"], 4023],
  ] as const) {
    const result = await invoke(["-j", "-s", ...args, "sticker.png"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "sticker.png", FileSize: expected }]);
  }
});

test("FileSize preserves native byte and SI unit thresholds", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [size, expected] of [
    [1999, "1999 bytes"], [2000, "2.0 kB"], [9999, "10.0 kB"],
    [10000, "10 kB"], [12345, "12 kB"], [1999999, "2000 kB"],
    [2000000, "2.0 MB"],
  ] as const) {
    const bytes = fixture("x".repeat(size - fixture("").length));
    assert.equal(bytes.length, size);
    await writeFuseFile(fs, "/image.png", bytes);
    const result = await invoke(["-s3", "-FileSize", "image.png"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${expected}\n`);
  }
});

test("system tags are available through synchronous extraction", async () => {
  const { evalSyncExiftool } = await import("./command.js");
  const bytes = fixture("Alice");
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-n", "-FileName", "-Directory", "-FileSize", "-FileTypeExtension", "photo.bin"], () => bytes), `photo.bin\n.\n${bytes.length}\nPNG\n`);
});


test("stdin exposes byte size and detected extension without virtual path tags", async () => {
  const bytes = fixture();
  const result = await invoke(["-j", "-n", "-FileName", "-Directory", "-FileSize", "-FileTypeExtension", "-"], undefined, undefined, undefined, undefined, (async function* () { yield bytes; })());
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "-", FileSize: bytes.length, FileTypeExtension: "PNG" }]);
});

test("system tag XML uses System and File namespaces", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", fixture());
  const result = await invoke(["-X", "-FileName", "-FileTypeExtension", "image.png"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("<System:FileName>image.png</System:FileName>"));
  assert.ok(result.stdout.includes("xmlns:System='http://ns.exiftool.org/File/System/1.0/'"));
  assert.ok(result.stdout.includes("<File:FileTypeExtension>png</File:FileTypeExtension>"));
});

test("CLI writes every admitted standard JPEG tag", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/tags.jpg", new Uint8Array([255,216,255,217]));
  const values = { ImageDescription: "1984", Make: "true", Model: "123", Software: "false", ModifyDate: "2026:09:26 12:00:00", Orientation: "6", UserComment: "null", DateTimeOriginal: "2020:01:02 03:04:05", CreateDate: "2021:02:03 04:05:06" };
  const write = await invoke(["-n", ...Object.entries(values).map(([name,value]) => "-" + name + "=" + value), "-overwrite_original", "tags.jpg"], fs);
  assert.equal(write.exitCode, 0, write.stderr);
  const read = await invoke(["-j", "-n", "tags.jpg"], fs);
  assert.equal(read.exitCode, 0, read.stderr);
  const tags = JSON.parse(read.stdout)[0];
  assert.deepEqual(Object.fromEntries(Object.keys(values).map(name => [name, tags[name]])), { ...values, ImageDescription: 1984, Make: true, Model: 123, Software: false, Orientation: 6 });
});

test("exiftool reads WEBP, DOCX, PPTX, XLSX, ODT, and EPUB metadata and FileType/MIMEType", async () => {
  const fs = createMemoryFuseFileSystem();
  // Minimal valid VP8X WebP (320x200)
  const webp = new Uint8Array(30);
  webp.set(new TextEncoder().encode("RIFF"), 0);
  webp.set(new TextEncoder().encode("WEBP"), 8);
  webp.set(new TextEncoder().encode("VP8X"), 12);
  new DataView(webp.buffer).setUint32(4, webp.length - 8, true);
  new DataView(webp.buffer).setUint32(16, 10, true);
  webp[24] = (320 - 1) & 0xff;
  webp[25] = ((320 - 1) >> 8) & 0xff;
  webp[27] = (200 - 1) & 0xff;
  webp[28] = ((200 - 1) >> 8) & 0xff;
  await writeFuseFile(fs, "/sample.webp", webp);
  const webpRes = await invoke(["-j", "sample.webp"], fs);
  assert.equal(webpRes.exitCode, 0, webpRes.stderr);
  const webpJson = JSON.parse(webpRes.stdout)[0];
  assert.equal(webpJson.FileType, "WEBP");
  assert.equal(webpJson.MIMEType, "image/webp");
  assert.equal(webpJson.ImageWidth, 320);
  assert.equal(webpJson.ImageHeight, 200);
});

test("JPEG selected JSON reads the checked-in JFIF image resolution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.jpg", await readFile(new URL("../../pdf-ast/src/fixtures/jpeg-RGB-0-0-17.jpg", import.meta.url)));
  const result = await invoke(["-j", "-s", "-XResolution", "-YResolution", "-ResolutionUnit", "source.jpg"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "source.jpg", XResolution: 1, YResolution: 1, ResolutionUnit: "None" }]);
});

test("JPEG selected JSON reads JFIF density and unit codes", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [unit, description] of [[0, "None"], [1, "inches"], [2, "cm"]] as const) {
    const bytes = new Uint8Array([255,216,255,224,0,16,74,70,73,70,0,1,1,unit,1,44,0,72,0,0,255,217]);
    await writeFuseFile(fs, "/source.jpg", bytes);
    for (const flags of [[], ["-n"], ["-ResolutionUnit#"]]) {
      const result = await invoke(["-j", "-s", "-XResolution", "-YResolution", ...(flags.includes("-ResolutionUnit#") ? [] : ["-ResolutionUnit"]), ...flags, "source.jpg"], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "source.jpg", XResolution: 300, YResolution: 72, ResolutionUnit: flags.length ? unit : description }]);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.jpg"), bytes);
    await writeFuseFile(fs, "/target.jpg", new Uint8Array([255,216,255,217]));
    const copied = await invoke(["-tagsFromFile", "source.jpg", "-overwrite_original", "target.jpg"], fs);
    assert.equal(copied.exitCode, 0, copied.stderr);
    const target = await invoke(["-j", "-n", "-XResolution", "-YResolution", "-ResolutionUnit", "target.jpg"], fs);
    assert.deepEqual(JSON.parse(target.stdout), [{ SourceFile: "target.jpg", XResolution: 300, YResolution: 72, ResolutionUnit: unit + 1 }]);
  }
});

test("JPEG EXIF resolution takes precedence over JFIF in either segment order", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.jpg", new Uint8Array([255,216,255,217]));
  const write = await invoke(["-n", "-XResolution=300", "-YResolution=150", "-ResolutionUnit=3", "-overwrite_original", "source.jpg"], fs);
  assert.equal(write.exitCode, 0, write.stderr);
  const exif = (await readFuseFile(fs, "/source.jpg")).subarray(2, -2);
  const jfif = [255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0];
  for (const segments of [[...jfif, ...exif], [...exif, ...jfif]]) {
    await writeFuseFile(fs, "/source.jpg", new Uint8Array([255,216,...segments,255,217]));
    const result = await invoke(["-j", "-s", "-XResolution", "-YResolution", "-ResolutionUnit", "source.jpg"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "source.jpg", XResolution: 300, YResolution: 150, ResolutionUnit: "cm" }]);
  }
});

test("JPEG ignores truncated JFIF and unrelated APP0 payloads", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const payload of [[74,70,73,70,0,1,1,0,0,1], [74,70,88,88,0,1,1,0,0,1,0,1,0,0]]) {
    await writeFuseFile(fs, "/source.jpg", new Uint8Array([255,216,255,224,0,payload.length + 2,...payload,255,217]));
    const result = await invoke(["-j", "-XResolution", "-YResolution", "-ResolutionUnit", "source.jpg"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "source.jpg" }]);
  }
});

test("JPEG CLI admits aliases, resolution selectors, comments and metadata copying", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.jpg", new Uint8Array([255,216,255,217]));
  await writeFuseFile(fs, "/target.jpg", new Uint8Array([255,216,255,217]));
  const write = await invoke(["-n", "-Author=Alice", "-DateTime=2026:01:02 03:04:05", "-XResolution=300", "-YResolution=145/2", "-ResolutionUnit=2", "-Comment=Camera note", "-overwrite_original", "source.jpg"], fs);
  assert.equal(write.exitCode,0,write.stderr);
  const read = await invoke(["-j","-n","source.jpg"], fs);
  const tags = JSON.parse(read.stdout)[0];
  for (const [name,value] of Object.entries({Artist:"Alice",ModifyDate:"2026:01:02 03:04:05",XResolution:300,YResolution:72.5,ResolutionUnit:2,Comment:"Camera note"})) assert.equal(tags[name],value,name);
  const selected = await invoke(["-s3","-XResolution","-Comment","source.jpg"],fs);
  assert.equal(selected.stdout,"300\nCamera note\n");
  const copied = await invoke(["-tagsFromFile","source.jpg","-overwrite_original","target.jpg"],fs);
  assert.equal(copied.exitCode,0,copied.stderr);
  const target = await invoke(["-s3","-Artist","-YResolution","-Comment","target.jpg"],fs);
  assert.equal(target.stdout,"Alice\n72.5\nCamera note\n");
});


test("standalone help aliases are useful without any VFS access", async () => {
  const fs = new Proxy(createMemoryFuseFileSystem(), {
    get() { throw new Error("Help must not access the VFS"); },
  });
  for (const flag of ["--help", "-help", "-?"]) {
    const result = await invoke([flag], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    for (const text of ["Usage:", "exiftool -j image.png", "-Title=Example", "PNG", "JPEG", "PDF", "maxOutputBytes", "--"]) {
      assert.ok(result.stdout.includes(text), text);
    }
    await assert.rejects(invoke([flag], fs, AbortSignal.abort(new Error("cancel help"))), /cancel help/);
    await assert.rejects(invoke([flag], fs, undefined, undefined, { limits: { maxOutputBytes: 1 } }), /output budget/);
  }
});

test("help names after the option terminator remain literal files", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const flag of ["--help", "-help", "-?"]) {
    await writeFuseFile(fs, "/" + flag, fixture("literal"));
    const result = await invoke(["-s3", "-Title", "--", flag], fs);
    assert.deepEqual(result, { exitCode: 0, stdout: "literal\n", stderr: "" });
  }
});


test("JPEG print conversion respects numeric CLI and SDK selectors in both read paths", async () => {
  const { createExiftoolArguments } = await import("./sdk.js");
  const orientations = ["Unknown (0)", "Horizontal (normal)", "Mirror horizontal", "Rotate 180", "Mirror vertical", "Mirror horizontal and rotate 270 CW", "Rotate 90 CW", "Mirror horizontal and rotate 90 CW", "Rotate 270 CW", "Unknown (9)"];
  const units = ["Unknown (0)", "None", "inches", "cm", "Unknown (4)"];
  for (const little of [false, true]) {
    for (let orientation = 0; orientation < orientations.length; orientation++) {
      const unit = orientation % units.length;
      // Independent TIFF SHORT entries, with no production writer involved.
      const bytes = new Uint8Array([255,216,255,225,0,46,69,120,105,102,0,0,
        77,77,0,42,0,0,0,8,0,2,
        1,18,0,3,0,0,0,1,0,0,0,0,
        1,40,0,3,0,0,0,1,0,0,0,0,0,0,0,0,255,217]);
      const view = new DataView(bytes.buffer, 12);
      bytes[12] = bytes[13] = little ? 73 : 77;
      view.setUint16(2, 42, little); view.setUint32(4, 8, little); view.setUint16(8, 2, little);
      for (const [entry, tag, value] of [[10, 0x112, orientation], [22, 0x128, unit]]) {
        view.setUint16(entry!, tag!, little); view.setUint16(entry! + 2, 3, little);
        view.setUint32(entry! + 4, 1, little); view.setUint16(entry! + 8, value!, little);
      }
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.jpg", bytes);
      for (const [numeric, tags, expected] of [
        [false, ["Orientation", "ResolutionUnit"], `${orientations[orientation]}\n${units[unit]}\n`],
        [true, ["Orientation", "ResolutionUnit"], `${orientation}\n${unit}\n`],
        [false, ["Orientation#", "ResolutionUnit"], `${orientation}\n${units[unit]}\n`],
        [false, ["Orientation", "ResolutionUnit#"], `${orientations[orientation]}\n${unit}\n`],
      ] as const) {
        const { args } = createExiftoolArguments({ files: ["image.jpg"], tags, numeric, style: "values" }, { signal: new AbortController().signal });
        assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
        assert.equal(evalSyncExiftool(undefined, args, () => bytes), expected);
      }
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
    }
  }
});


test("JPEG enum writes convert labels and skip invalid PrintConv assignments", async () => {
  const original = new Uint8Array(await readFile(new URL("../../pdf-ast/src/fixtures/jpeg-rgb-direct.jpg", import.meta.url)));
  for (const [flags, orientation, unit] of [[[], "Rotate 180", "inches"], [[], "rotate 180", "INCHES"], [["-n"], "3", "2"]] as const) {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.jpg", original);
    const args = [...flags, `-Orientation=${orientation}`, `-ResolutionUnit=${unit}`, "-overwrite_original", "image.jpg"];
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
    assert.equal((await invoke(["-n", "-s3", "-Orientation", "-ResolutionUnit", "image.jpg"], fs)).stdout, "3\n2\n");
    let written: Uint8Array | undefined;
    assert.equal(evalSyncExiftool(undefined, args, () => original, (_path, bytes) => { written = bytes; return true; }), "    1 image files updated\n");
    assert.deepEqual(written, await readFuseFile(fs, "/image.jpg"));
  }
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/image.jpg", original);
  const qualified = await invoke(["-Orientation#=3", "-ResolutionUnit#=2", "-overwrite_original", "image.jpg"], fs);
  assert.equal(qualified.exitCode, 0, qualified.stderr);
  assert.equal((await invoke(["-n", "-s3", "-Orientation", "-ResolutionUnit", "image.jpg"], fs)).stdout, "3\n2\n");
  const deleted = await invoke(["-Orientation=", "-ResolutionUnit=", "-overwrite_original", "image.jpg"], fs);
  assert.equal(deleted.exitCode, 0, deleted.stderr);
  assert.equal((await invoke(["-s3", "-Orientation", "image.jpg"], fs)).stdout, "");
  await writeFuseFile(fs, "/image.jpg", original);
  const invalid = ["-Orientation=3", "-ResolutionUnit=2", "image.jpg"];
  assert.deepEqual(await invoke(invalid, fs), { exitCode: 1, stdout: "", stderr: "Warning: Can't convert IFD0:Orientation (not in PrintConv)\nWarning: Can't convert IFD0:ResolutionUnit (not in PrintConv)\nNothing to do.\n" });
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.jpg"]);
  assert.equal(evalSyncExiftool(undefined, invalid, () => original, () => { assert.fail("invalid assignments must not publish"); }), undefined);
  const mixed = await invoke(["-Orientation=3", "-ResolutionUnit=cm", "-overwrite_original", "image.jpg"], fs);
  assert.equal(mixed.exitCode, 0, mixed.stderr);
  assert.equal(mixed.stderr, "Warning: Can't convert IFD0:Orientation (not in PrintConv)\n");
  assert.equal((await invoke(["-n", "-s3", "-ResolutionUnit", "image.jpg"], fs)).stdout, "3\n");
});

test("JPEG -all= CLI preserves Adobe APP14 without leaving backups", async () => {
  for (const app14 of [adobeApp14, []]) {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array([255,216,...app14,...jpegRemovableMetadata,...jpegFrameScan]);
    const expected = new Uint8Array([255,216,...app14,...jpegFrameScan]);
    await writeFuseFile(fs, "/image.jpg", input);
    const args = ["-all=", "-overwrite_original", "image.jpg"];
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), expected);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.jpg"]);
    let written: Uint8Array | undefined;
    assert.equal(evalSyncExiftool(undefined, args, () => input, (_path, bytes) => { written = bytes; return true; }), "    1 image files updated\n");
    assert.deepEqual(written, expected);
  }
});

test("JPEG exposure writes and PNG shifts publish through CLI and typed SDK with original backups", async () => {
  const { createExiftoolArguments } = await import("./sdk.js");
  for (const typed of [false, true]) {
    for (const format of ["jpg", "png"]) {
      const fs = createMemoryFuseFileSystem();
      const bytes = format === "jpg" ? new Uint8Array([255,216,...jpegFrameScan]) : fixture("10", "20");
      await writeFuseFile(fs, "/image." + format, bytes);
      const assignments = format === "jpg" ? [{ name: "ExposureTime", operation: "set" as const, value: "1/125" }, { name: "ISO", operation: "set" as const, value: "100" }]
        : [{ name: "Title", operation: "add" as const, value: "2" }];
      const generated = createExiftoolArguments({ files: ["image." + format], assignments }, { signal: new AbortController().signal });
      const args = typed ? generated.args : [...assignments.map(a => `-${a.name}${a.operation === "add" ? "+" : ""}=${a.value}`), "image." + format];
      const result = await invoke(args, fs);
      assert.deepEqual(result, { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/image." + format + "_original"), bytes);
      const read = await invoke(["-s3", ...(format === "jpg" ? ["-ExposureTime", "-ISO"] : ["-a", "-Title"]), "image." + format], fs);
      assert.equal(read.exitCode, 0, read.stderr);
      assert.equal(read.stdout, format === "jpg" ? "1/125\n100\n" : "12\n22\n");
    }
  }
});
