import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-rtf-header-underline.json" with {type: "json"};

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

async function storyRuns(bytes: Uint8Array) {
  let state = {story: "", underline: false};
  const stack: typeof state[] = [], runs: Record<string, [string, boolean][]> = {header: [], footer: []};
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") {stack.push(state); state = {...state};}
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (token.name === "header" || token.name === "footer") state.story = token.name;
      if (token.name === "plain" || token.name === "ulnone") state.underline = false;
      if (token.name === "ul") state.underline = token.parameter !== 0;
    } else if (token.kind === "byte" && state.story) runs[state.story]!.push([String.fromCharCode(token.byte), state.underline]);
  }
  return runs;
}

// Recorded WASM results cover scoped single underlining, inherited underlining
// with an explicit none span and restoration, and a matched plain control.
for (const sample of reference.cases) it(`preserves recorded header underline scopes: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const rtf = await convert(input), runs = await storyRuns(rtf);
  const expected = (prefix: string) => [`${prefix}[First `, "Middle", " Last]"].flatMap((text, index) =>
    Array.from(text, character => [character, sample.underline[index]!] as const));
  assert.deepEqual(runs.header, expected("HDR"));
  assert.deepEqual(runs.footer, expected("FTR"));
  for (const route of ["direct", "rtf"] as const) {
    const pdf = PdfDocument.load(await convert(route === "direct" ? input : rtf, route === "direct" ? "odt" : "rtf", "pdf"));
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), {glyphs, paths} = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      assert.deepEqual(page.extractText().split("\n").filter(Boolean).sort(), [`BODY ${index + 1}`, "FTR[First Middle Last]", "HDR[First Middle Last]"]);
      const top = Math.max(...glyphs.map(glyph => glyph.baselineY)), bottom = Math.min(...glyphs.map(glyph => glyph.baselineY));
      const header = glyphs.filter(glyph => glyph.baselineY === top), footer = glyphs.filter(glyph => glyph.baselineY === bottom);
      const body = glyphs.filter(glyph => glyph.baselineY !== top && glyph.baselineY !== bottom);
      for (const [story, characters] of [[header, expected("HDR")], [footer, expected("FTR")], [body, Array.from(`BODY ${index + 1}`, character => [character, false] as const)]] as const) {
        assert.equal(story.map(glyph => glyph.unicode).join(""), characters.map(([character]) => character).join(""));
        for (const [at, glyph] of story.entries()) {
          if (glyph.unicode === " ") continue;
          const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
          const strokes = paths.filter(path => {
            const [start, end] = path.segments;
            return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
              && start.y === end.y && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
          });
          assert.equal(strokes.length, Number(characters[at]![1]), `${route} page ${index + 1}, ${glyph.unicode} at ${at}`);
        }
      }
    }
  }
});
