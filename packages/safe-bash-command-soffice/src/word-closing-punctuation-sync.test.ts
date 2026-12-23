import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/word-closing-punctuation/sync-lines.json" with {type: "json"};

for (const route of ["sync", "command"] as const)
for (const sample of reference.samples)
it(`keeps recorded closing-punctuation boundaries through ${route}: ${sample.file}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/word-closing-punctuation/${sample.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const original = input.slice(), source = `/input.${sample.file.endsWith("docx") ? "docx" : "odt"}`;
  const args = ["--headless", "--convert-to", "pdf", source];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([[source, input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()].sort(), [source, "/input.pdf"].sort());
    assert.deepEqual(files.get(source), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, source, input);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, source), original);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const lines = new Map<number, string>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  const actual = [...lines.values()];
  assert.equal(actual.join(""), sample.authoredText);
  // The saved Latin reference extracts one unauthored space after A. Check
  // its exact raw lines and the shared boundary without normalizing whitespace.
  if (sample.file.startsWith("latin-control")) {
    assert.deepEqual(sample.lines, ["中文中文中", "A 中文"]);
    assert.deepEqual(actual, [sample.lines[0], "A中文"]);
  } else assert.deepEqual(actual, sample.lines);
});
