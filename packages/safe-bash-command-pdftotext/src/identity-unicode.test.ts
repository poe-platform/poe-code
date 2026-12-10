import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// Apache PDFBox 289a0b2c5bb15f5657ec8caa12da34532bf72cb9,
// pdfbox/src/test/resources/input/sample_fonts_solidconvertor.pdf (Apache-2.0).
// SHA256: 7400ec41f4274975fc4ae2d3eea076a2910491a74c97a7c2dfa653a84eac9c0a
const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-solidconvertor.pdf", import.meta.url));

for (const mode of ["default", "layout", "raw", "bbox", "html"]) {
  test(`extracts named identity ToUnicode Czech text: ${mode}`, async () => {
    const html = mode === "html";
    const args = html ? ["-xml", "-hidden", "-stdout", "/input.pdf"] : [
      ...(mode === "default" ? [] : [`-${mode}`]), "/input.pdf", "-",
    ];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await (html ? createPdftohtmlCommand() : createPdftotextCommand()).execute({
      command: html ? "pdftohtml" : "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const files = new Map([["/input.pdf", input]]);
    const helper = await (html ? runPdftohtmlCli : runPdftotextCli)(args, files);
    assert.equal(helper.exitCode, 0, helper.stderr);
    const output = "stdout" in helper ? helper.stdout : helper.output;
    assert.equal(Buffer.concat(stdout).toString(), output);
    if (html) assert.deepEqual(runPdftohtmlCliSync(args, files), helper);
    if (mode === "bbox") {
      for (const word of ["Verdana:", "Sans", "serif:", "pokusný", "češtinou", "ěščřžýáíé"])
        assert.ok(output.includes(`>${word}</word>`), word);
    } else {
      let text = output;
      if (html) {
        const parser = new SaxesParser(), runs: string[] = [];
        let insideText = false, run = "";
        parser.on("opentag", tag => { if (tag.name === "text") { insideText = true; run = ""; } });
        parser.on("text", value => { if (insideText) run += value; });
        parser.on("closetag", tag => { if (tag.name === "text") { runs.push(run); insideText = false; } });
        parser.write(output).close();
        text = runs.join(" ");
      }
      for (const font of ["Verdana", "Sans serif"])
        assert.ok(text.includes(`${font}: Toto je pokusný text s češtinou – ěščřžýáíé`), output);
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
