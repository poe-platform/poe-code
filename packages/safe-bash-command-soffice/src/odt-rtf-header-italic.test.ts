import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/odt-rtf-header-italic.json" with {type: "json"};

async function convert(input: Uint8Array, source = "odt", format = "rtf") {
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

function stories(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length, true), groups = new Map<number, number>(), colors = new Map<number, number>();
  const result: Record<string, [string, boolean][]> = {header: [], footer: [], body: []};
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") {
      assert.equal(event.pageField, undefined, "these controls contain no fields");
      for (const character of event.value) if (character.trim()) result[story]!.push([character, event.italic]);
    }
    step = parser.next(value);
  }
  return result;
}

// Recorded WASM exports and rereads cover scoped italic, inherited italic with
// an explicit upright span, and a plain control in both repeating stories.
for (const sample of reference.cases) it(`preserves header italic posture and resets: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const expected = sample.pages.map(page => page.flatMap(run => [...run.text]
    .filter(character => character.trim()).map(character => [character, run.italic] as const)));
  const rtf = await convert(input);
  const actual = stories(rtf), storyLength = "HDR[FirstMiddleLast]".length;
  assert.deepEqual(actual.header, expected[0]!.slice(0, storyLength));
  assert.deepEqual(actual.footer, expected[0]!.slice(storyLength, storyLength * 2));
  assert.deepEqual(actual.body, expected.flatMap(page => page.slice(storyLength * 2)));
  for (const pdfBytes of [await convert(input, "odt", "pdf"), await convert(rtf, "rtf", "pdf")]) {
    const pdf = PdfDocument.load(pdfBytes);
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, characters] of expected.entries()) {
      const page = pdf.getPage(index);
      assert.deepEqual([page.width, page.height], [612, 792]);
      const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontName.includes("Oblique") || glyph.fontName.includes("Italic")]).sort(),
        [...characters].sort());
    }
  }
});
