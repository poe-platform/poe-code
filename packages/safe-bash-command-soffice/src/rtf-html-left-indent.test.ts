import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// Left indents recorded from LibreOffice WASM 2.7.2 RTF → DOCX imports,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; twips converted to points.
const cases = [
  {name: "plain", body: String.raw`Before\par Target\par After`, left: [0, 0, 0]},
  {name: "small", body: String.raw`Before\par \li720 Target\par \li0 After`, left: [0, 36, 0]},
  {name: "large", body: String.raw`Before\par \li1440 Target\par \li0 After`, left: [0, 72, 0]},
  {name: "group restoration", body: String.raw`\li720 Before\par {\li1440 Target\par }After`, left: [36, 72, 36]},
  {name: "paragraph reset", body: String.raw`\li720 Before\par \pard Target\par After`, left: [36, 0, 0]},
  {name: "explicit zero", body: String.raw`\li720 Before\par \li0 Target\par After`, left: [36, 0, 0]},
  {name: "alignment", body: String.raw`Before\par \qc\li720 Target\par \pard After`, left: [0, 36, 0]}
];

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML left paragraph indents (${route}, ${sample.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${sample.body}}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/out/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "group restoration") {
      const syncFiles = new Map([["/input.rtf", input]]);
      assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
      assert.deepEqual(syncFiles.get("/out/input.html"), output);
    }
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    output = await readFuseFile(fs, "/out/input.html");
    if (sample.name === "group restoration") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/out/input.html"), output);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "out"]);
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["input.html"]);
  }
  const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
  assert.deepEqual(blocks.map(block => ({kind: block.kind, text: block.text, left: block.indent?.left ?? 0, alignment: block.alignment ?? "left"})),
    ["Before", "Target", "After"].map((text, index) => ({kind: "paragraph", text, left: sample.left[index], alignment: sample.name === "alignment" && index === 1 ? "center" : "left"})));
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps indented HTML output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(String.raw`{\rtf1\li720\fi360\ri720 Before\par {\li1440\fi-360\ri1440 Target\par }After}`), saved = new TextEncoder().encode("saved");
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/input.html", saved);
  const args = ["--convert-to", "html", "/input.rtf"], files = new Map([["/input.rtf", input]]);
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
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
});
