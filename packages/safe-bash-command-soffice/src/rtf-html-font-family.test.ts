import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const cases = [
  ["plain", "Before Target After", "", "Before Target After"],
  ["direct", String.raw`Before {\f1 Target} After`, "Target", "Before Target After"],
  ["reset", String.raw`Before {\f1 Target\f0 Plain} After`, "Target", "Before TargetPlain After"],
  ["nested", String.raw`Before {\f1 Outer {\f0 Plain} Target} After`, "OuterTarget", "Before Outer Plain Target After"],
  ["plain reset", String.raw`Before {\f1 Target\plain Plain} After`, "Target", "Before TargetPlain After"],
  ["escaped and paged", "a".repeat(4094) + String.raw`{\f1 <&\u233?Target>} After`, "<&éTarget>", "a".repeat(4094) + "<&éTarget> After"],
  ["combined emphasis", String.raw`Before {\b\i\ul\f1 Both {\f0 Plain} Target} After`, "BothTarget", "Before Both Plain Target After"]
];

for (const [name, body, arialText, expectedText] of cases) it(`retains scoped RTF HTML font family (${name})`, async () => {
  // The first five controls reproduce the original reduced RTF inputs.
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}}{\colortbl;\red255\green0\blue0;}\f0\fs24 ${body}}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  const expected = files.get("/input.html")!;
  const expectedBlocks = parseHtmlBlocks(new TextDecoder().decode(expected));
  assert.equal(expectedBlocks.map(block => block.text).join(""), expectedText);
  for (const block of expectedBlocks) {
    assert.equal((block.styles ?? []).reduce((length, style) => {
      assert.ok(style.fontFamily === "Times New Roman" || style.fontFamily === "Arial", "default and authored font families");
      assert.equal(style.size, 12);
      assert.equal(style.color, "000000");
      assert.equal(style.bold, name === "combined emphasis" && style.start >= 7 && style.end <= 24);
      assert.equal(style.italic, style.bold);
      assert.equal(!!style.underline, style.bold);
      assert.equal(!!style.strike, false);
      return length + style.end - style.start;
    }, 0), block.text!.length, "every character has an explicit font family");
  }
  assert.equal(expectedBlocks.flatMap(block => (block.styles ?? []).filter(style => style.fontFamily === "Arial").map(style => block.text!.slice(style.start, style.end))).join("").split(" ").join(""), arialText, "byte API");
  assert.deepEqual(files.get("/input.rtf"), original);
  if (name === "nested" || name === "plain") {
    const syncFiles = new Map([["/input.rtf", input]]);
    assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
    assert.deepEqual(syncFiles.get("/input.html"), expected, "sync byte API");
    assert.deepEqual(syncFiles.get("/input.rtf"), original);
  }
  // Both public file routes share the retained renderer.
  for (const route of (name === "nested" || name === "plain") ? ["file", "command"] : ["file"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/input.html");
    const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
    assert.equal(blocks.flatMap(block => (block.styles ?? []).filter(style => style.fontFamily === "Arial").map(style => block.text!.slice(style.start, style.end))).join("").split(" ").join(""), arialText, route);
    assert.deepEqual(output, expected, route);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps font-family HTML output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}}\f0 Before {\f1 Target} After}`), saved = new TextEncoder().encode("saved");
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.html", saved);
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "html", "/input.rtf"];
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  const scratch = new Set<unknown>();
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      scratch.delete(args[1]); return target.release(...args);
    };
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(args, {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: files.get("/input.html")!.length - 1} : {},
    stdout: {async write() {}}, stderr: {async write() {assert.fail("unexpected diagnostic");}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
