import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const mode of [[], ["-xml"], ["-s"], ["-c", "-noframes"]]) {
  for (const zoom of [undefined, 1, 3, 1.25]) {
    test(`image sizing at zoom ${zoom ?? "default"} in ${mode.join(" ") || "HTML"}`, async () => {
      const doc = PdfDocument.create();
      doc.addPage([200, 100]).drawImage(doc.embedRgbImage(200, 100, new Uint8Array(200 * 100 * 3)), {
        x: 0, y: 0, width: 200, height: 100,
      });
      const input = doc.save();
      const args = [...mode, ...(zoom === undefined ? [] : ["-zoom", String(zoom)]), "input.pdf", mode.includes("-xml") ? "report.xml" : "report.html"];
      const output = mode.includes("-xml") ? "report.xml" : mode.includes("-s") ? "report-html.html" : mode.length === 0 ? "reports.html" : "report.html";
      const expected = mode.length === 0 ? '<img src="report-1_1.png"/>'
        : `width="${Math.round(200 * (zoom ?? 1.5))}" height="${Math.round(100 * (zoom ?? 1.5))}"`;
      for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
        const files = new Map([["input.pdf", input]]);
        const result = await run(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        const markup = new TextDecoder().decode(files.get(output));
        assert.ok(markup.includes(expected), markup);
      }
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", input);
      const argumentValues = createCommandArguments(args);
      let stderr = "";
      const decoder = new TextDecoder();
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      const markup = decoder.decode(await readFuseFile(fs, "/" + output));
      assert.ok(markup.includes(expected), markup);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
