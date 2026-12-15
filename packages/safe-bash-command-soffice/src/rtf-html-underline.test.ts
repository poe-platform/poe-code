import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const cases = [
  ["plain", "Before Target After", ""],
  ["direct", String.raw`Before {\ul Target} After`, "Target"],
  ["reset", String.raw`Before {\ul Target\ulnone Plain} After`, "Target"],
  ["nested", String.raw`Before {\ul Outer {\ulnone Plain} Target} After`, "OuterTarget"],
  ["plain reset", String.raw`Before {\ul Target\plain Plain} After`, "Target"],
  ["numeric reset", String.raw`Before {\ul Target\ul0 Plain} After`, "Target"],
  ["escaped and paged", "a".repeat(4094) + String.raw`{\ul <&\u233?Target>} After`, "<&éTarget>"],
  ["bold italic underline", String.raw`Before {\b\i\ul Both {\ulnone Plain} Target} After`, "BothTarget"]
];

for (const [name, body, underline] of cases) it(`retains scoped RTF HTML underline (${name})`, async () => {
  // The first five controls reproduce the original reduced RTF inputs.
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}}{\colortbl;\red255\green0\blue0;}\f0\fs24 ${body}}`);
  const args = ["--headless", "--convert-to", "html", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  // Both public file routes share the retained renderer.
  for (const route of name === "nested" ? ["file", "command"] : ["file"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/input.html");
    const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
    assert.equal(blocks.flatMap(block => (block.styles ?? []).filter(style => style.underline).map(style => block.text!.slice(style.start, style.end))).join("").split(" ").join(""), underline, route);
    assert.deepEqual(output, files.get("/input.html"), route);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps underlined HTML output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(String.raw`{\rtf1 Before {\ul Target} After}`), saved = new TextEncoder().encode("saved");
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
