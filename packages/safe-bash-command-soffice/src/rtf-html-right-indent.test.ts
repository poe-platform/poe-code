import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// Right indents recorded from LibreOffice WASM 2.7.2 RTF → DOCX imports,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; twips converted to points.
const cases = [
  {name: "plain", body: String.raw`Before\par Target\par After`, right: [0, 0, 0]},
  {name: "small", body: String.raw`Before\par \ri720 Target\par \ri0 After`, right: [0, 36, 0]},
  {name: "large", body: String.raw`Before\par \ri1440 Target\par \ri0 After`, right: [0, 72, 0]},
  {name: "group restoration", body: String.raw`\ri720 Before\par {\ri1440 Target\par }After`, right: [36, 72, 36]},
  {name: "paragraph reset", body: String.raw`\ri720 Before\par \pard Target\par After`, right: [36, 0, 0]},
  {name: "explicit zero", body: String.raw`\ri720 Before\par \ri0 Target\par After`, right: [36, 0, 0]},
  {name: "combined", body: String.raw`Before\par \qr\li360\fi180\ri720 Target\par \pard After`, right: [0, 36, 0]},
  ...[0, 720].map(right => ({name: `wrap ${right}`, body: String.raw`Before\par \ri${right} Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.\par \ri0 After`, right: [0, right / 20, 0]}))
];

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML right paragraph indents (${route}, ${sample.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\paperw4800\paperh6400\margl720\margr720\margt720\margb720\f0\fs24 ${sample.body}}`);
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
  assert.deepEqual(blocks.map(block => ({kind: block.kind, text: block.text, right: block.indent?.right ?? 0, left: block.indent?.left ?? 0, first: block.indent?.firstLine ?? 0, alignment: block.alignment ?? "left"})),
    ["Before", sample.name.startsWith("wrap") ? "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu." : "Target", "After"].map((text, index) => ({kind: "paragraph", text, right: sample.right[index], left: sample.name === "combined" && index === 1 ? 18 : 0, first: sample.name === "combined" && index === 1 ? 9 : 0, alignment: sample.name === "combined" && index === 1 ? "right" : "left"})));
});
