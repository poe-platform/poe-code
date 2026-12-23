import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recorded from "./fixtures/html-dump.json" with { type: "json" };

const signal = new AbortController().signal;
async function setup(args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const carrier = createCommandArguments(args);
  return { fs, stdout, stderr, async run() {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal: executionSignal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } };
}
function text(html: string): string {
  let result = "", inside = false;
  for (const character of html) {
    if (character === "<") inside = true;
    else if (character === ">") inside = false;
    else if (!inside) result += character;
  }
  return result.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
}
for (const row of recorded.cases) test("JPEG HTML byte dump matches recorded offsets and labels: " + row.args[0], async () => {
  const execution = await setup(row.args);
  const result = await execution.run();
  assert.equal(result.exitCode, row.exitCode);
  assert.equal(result.stderr, row.stderr);
  assert.ok(result.stdout.startsWith("<!DOCTYPE HTML"));
  assert.ok(result.stdout.includes("HTML Dump (image.jpg)"));
  const columns = result.stdout.split("<pre>").slice(1).map(part => text(part.split("</pre>")[0]!));
  assert.deepEqual(columns[0]!.trim().split("\n").map(line => line.trim()), row.addresses);
  assert.equal(columns[1]!.split(" ").join("").split("\n").join(""), recorded.files["image.jpg"]);
  assert.equal(columns[3]!.split("\n").filter(Boolean).join(" "), row.labels.join(" "));
  const labelLines = columns[3]!.split("\n");
  assert.equal(columns[0]!.split("\n")[labelLines.indexOf("IFD0-03 Artist")]!.trim(), row.args[0] === "-htmlDump" ? "002e" : "-0018");
  assert.equal(columns[0]!.split("\n")[labelLines.indexOf("ExifIFD-02 ISO")]!.trim(), row.args[0] === "-htmlDump" ? "008e" : "0048");
  assert.ok(result.stdout.includes("A &amp; B &lt;Blue&gt;"));
  assert.ok(result.stdout.includes("<tr><td>ISO</td><td>100</td></tr>"));
  for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(execution.fs, "/" + name)).toString("hex"), hex);
  assert.equal((await readFuseDirectory(execution.fs, "/")).length, 2);
});

test("HTML dump SDK and synchronous extraction use the selected offset", async () => {
  const args = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], htmlDump: 100 }, { signal });
  const result = await (await setup(args.args)).run();
  assert.equal(result.exitCode, 0);
  assert.equal(evalSyncExiftool(Buffer.from(recorded.files["image.jpg"], "hex"), ["-htmlDump100", "-ISO", "-Artist", "image.jpg"], () => Buffer.from(recorded.files["image.jpg"], "hex")), result.stdout);
});

test("HTML dumps preserve files when input, work, storage or output admission fails", async () => {
  for (const key of ["maxInputBytes", "maxWork", "maxRetainedBytes", "maxDecodedBytes", "maxOutputBytes"] as const) {
    const execution = await setup(recorded.cases[0]!.args, { limits: { [key]: 1 } });
    await assert.rejects(execution.run(), /budget exceeded/);
    assert.equal(execution.stdout.length, 0);
    for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(execution.fs, "/" + name)).toString("hex"), hex);
  }
  const controller = new AbortController();
  const execution = await setup(recorded.cases[0]!.args, undefined, controller.signal);
  controller.abort(new Error("cancel dump"));
  await assert.rejects(execution.run(), /cancel dump/);
  assert.equal(execution.stdout.length, 0);
});

test("HTML dump rendering admits cumulative work, storage and output before returning", async () => {
  const { renderHtmlDump } = await import("./html-dump.js");
  const { Resources } = await import("./resources.js");
  const bytes = Buffer.from(recorded.files["image.jpg"], "hex");
  const usage = new Resources({ signal });
  const html = renderHtmlDump(bytes, "café水<&>.jpg", true, usage);
  assert.ok(html.includes("caf&eacute;&#x6c34;&lt;&amp;&gt;.jpg"));
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"], ["output", "maxOutputBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: usage.usage[kind] - 1 });
    assert.throws(() => renderHtmlDump(bytes, "café水<&>.jpg", true, bounded), /budget exceeded/);
  }
});

test("HTML dump diagnostics count exact UTF-8 bytes and share the output allowance", async () => {
  const args = ["-htmlDump", "café水.jpg"];
  const expected = "Error: File not found - café水.jpg\n";
  const bytes = Buffer.byteLength(expected);
  const exact = await (await setup(args, { limits: { maxOutputBytes: bytes } })).run();
  assert.deepEqual(exact, { exitCode: 1, stdout: "", stderr: expected });
  const short = await setup(args, { limits: { maxOutputBytes: bytes - 1 } });
  await assert.rejects(short.run(), /output budget exceeded/);
  assert.equal(short.stderr.length, 0);
  const normal = await (await setup(recorded.cases[0]!.args)).run();
  const bounded = await setup([...recorded.cases[0]!.args, "other.jpg"], { limits: { maxOutputBytes: Buffer.byteLength(normal.stdout) } });
  await assert.rejects(bounded.run(), /output budget exceeded/);
  assert.ok(Buffer.concat(bounded.stdout).length + Buffer.concat(bounded.stderr).length <= Buffer.byteLength(normal.stdout));
});

test("HTML dump rejects invalid offsets and write/output combinations without changing files", async () => {
  for (const flags of [["-htmlDump-1"], ["-htmlDump1.5"], ["-htmlDump9007199254740992"], ["-htmlDump", "-j"], ["-htmlDump", "-Artist=changed"]]) {
    const execution = await setup([...flags, "image.jpg"]);
    assert.equal((await execution.run()).exitCode, 1);
    assert.equal(execution.stdout.length, 0);
    assert.equal(Buffer.from(await readFuseFile(execution.fs, "/image.jpg")).toString("hex"), recorded.files["image.jpg"]);
  }
  for (const offset of [true, 0, 100] as const) {
    const args = createExiftoolArguments({ files: ["image.jpg"], htmlDump: offset }, { signal });
    assert.equal((await (await setup(args.args)).run()).exitCode, 0);
  }
  assert.throws(() => createExiftoolArguments({ files: ["image.jpg"], htmlDump: -1 }, { signal }), /Invalid HTML dump offset/);
});

test("HTML dump rejects cyclic EXIF and truncated JPEG without emitting a partial dump", async () => {
  const bytes = Buffer.from(recorded.files["image.jpg"], "hex");
  const cyclic = Buffer.from(bytes);
  cyclic.writeUInt32BE(8, 112); // IFD0's next directory points to itself.
  for (const input of [cyclic, bytes.subarray(0, 48)]) {
    const execution = await setup(["-htmlDump", "image.jpg"]);
    await writeFuseFile(execution.fs, "/image.jpg", input);
    const result = await execution.run();
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Cyclic EXIF|Truncated JPEG/);
    assert.deepEqual(Buffer.from(await readFuseFile(execution.fs, "/image.jpg")), input);
  }
});

test("HTML dump uses zero without EXIF and labels each file's own bytes", async () => {
  const bytes = Buffer.from(recorded.files["image.jpg"], "hex");
  const withoutExif = Buffer.concat([bytes.subarray(0, 20), bytes.subarray(292)]);
  const execution = await setup(["-htmlDump", "-ISO", "image.jpg"]);
  await writeFuseFile(execution.fs, "/image.jpg", withoutExif);
  const result = await execution.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("<pre> 0000\n"));
  assert.ok(!result.stdout.includes("ExifIFD"));
  assert.deepEqual(Buffer.from(await readFuseFile(execution.fs, "/image.jpg")), withoutExif);
  const multiple = await (await setup(["-htmlDump100", "-ISO", "-Artist", "image.jpg", "other.jpg"])).run();
  assert.equal(multiple.exitCode, 0);
  assert.ok(multiple.stdout.includes("HTML Dump (other.jpg)"));
  assert.ok(multiple.stdout.includes("LensModel"));
  assert.ok(multiple.stdout.includes("<tr><td>ISO</td><td>200</td></tr>"));
  assert.ok(multiple.stdout.includes("<tr><td>Artist</td><td>Green</td></tr>"));
});
