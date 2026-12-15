import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

// First-line indents recorded from LibreOffice WASM 2.7.2 RTF → DOCX imports,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; twips converted to points.
const cases = [
  {name: "plain", body: String.raw`Before\par Target\par After`, firstLine: [0, 0, 0]},
  {name: "small", body: String.raw`Before\par \fi360 Target\par \fi0 After`, firstLine: [0, 18, 0]},
  {name: "large", body: String.raw`Before\par \fi720 Target\par \fi0 After`, firstLine: [0, 36, 0]},
  {name: "group restoration", body: String.raw`\fi360 Before\par {\fi720 Target\par }After`, firstLine: [18, 36, 18]},
  {name: "paragraph reset", body: String.raw`\fi360 Before\par \pard Target\par After`, firstLine: [18, 0, 0]},
  {name: "hanging and zero", body: String.raw`Before\par \fi-360 Target\par \fi0 After`, firstLine: [0, -18, 0]},
  {name: "soft break", body: String.raw`Before\par \fi360 Target\line Continuation\par \fi0 After`, firstLine: [0, 18, 0]},
  {name: "left and alignment", body: String.raw`Before\par \qc\li720\fi-360 Target\par \pard After`, firstLine: [0, -18, 0]}
];

for (const route of ["async", "file"] as const) for (const sample of cases) it(`preserves RTF HTML first-line paragraph indents (${route}, ${sample.name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${sample.body}}`);
  const original = input.slice(), args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.rtf"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/out/input.html")!;
    assert.deepEqual(files.get("/input.rtf"), original);
    if (sample.name === "hanging and zero") {
      const syncFiles = new Map([["/input.rtf", input]]);
      assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 0);
      assert.deepEqual(syncFiles.get("/out/input.html"), output);
    }
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      output = await readFuseFile(fs, "/out/input.html");
      if (sample.name === "hanging and zero") {
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/out/input.html"), output);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "out"]);
      assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["input.html"]);
    } finally { await fs.destroy(); }
  }
  const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
  assert.deepEqual(blocks.map(block => ({kind: block.kind, text: block.text, firstLine: block.indent?.firstLine ?? 0, left: block.indent?.left ?? 0, right: block.indent?.right ?? 0, alignment: block.alignment ?? "left"})),
    ["Before", sample.name === "soft break" ? "Target\nContinuation" : "Target", "After"].map((text, index) => ({
      kind: "paragraph", text, firstLine: sample.firstLine[index], left: sample.name === "left and alignment" && index === 1 ? 36 : 0, right: 0,
      alignment: sample.name === "left and alignment" && index === 1 ? "center" : "left"
    })));
});
