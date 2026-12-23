import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-rtf-header-family.json" with {type: "json"};

async function convert(input: Uint8Array, source: "odt" | "rtf", format: "rtf" | "pdf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${source}`, `input.${format}`].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2 RTF rereads retain
// Sans/Mono/Sans spans and Mono/Sans/Mono paragraph resets in both stories.
// Compare every nonspace story character's family and size, independent of geometry.
for (const sample of reference.cases) it(`preserves ODT header font families through RTF: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const rtf = await convert(input, "odt", "rtf");
  const pdf = PdfDocument.load(await convert(rtf, "rtf", "pdf"));
  assert.equal(pdf.pageCount, sample.bodyPages.length);
  for (const [index, body] of sample.bodyPages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const lines = new Map<number, [string, string, number][]>();
    for (const glyph of page.evaluateDisplayList().glyphs) {
      const line = lines.get(glyph.baselineY) ?? [];
      lines.set(glyph.baselineY, line);
      for (const char of glyph.unicode) if (char.trim()) line.push([char, glyph.fontName, glyph.fontSize]);
    }
    const actual = [...lines.values()].filter(line => line.length);
    assert.deepEqual(actual.map(line => line.map(([char]) => char).join("")).sort(),
      [body, ...sample.stories.map(line => line.map(run => run.text).join(""))]
        .map(text => [...text].filter(char => char.trim()).join("")).sort());
    const stories = actual.filter(line => ["H", "F"].includes(line[0]![0])).sort();
    const wanted = sample.stories.map(line => line.flatMap(({text, font, size}) =>
      [...text].filter(char => char.trim()).map(char => [char, font, size]))).sort();
    assert.deepEqual(stories, wanted, `header and footer on page ${index + 1}`);
  }
});
