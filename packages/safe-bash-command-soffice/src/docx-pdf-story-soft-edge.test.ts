import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile, type FuseFileHandle} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/docx-story-soft-edge/reference.json" with {type: "json"};

function storyInput(story: string, mode: string): Uint8Array {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-soft-edge/${story}.docx`, import.meta.url))));
  const storyPath = `word/audit-${story === "alpha" ? "header" : story}.xml`;
  const radii = {zero: 0, half: 6350, two: 25400, four: 50800};
  if (mode !== "plain") {
    const radius = radii[mode as keyof typeof radii];
    const effect = radius === undefined ? "" : `<a:softEdge rad="${radius}"/>`;
    entries.set(storyPath, new TextEncoder().encode(new TextDecoder().decode(entries.get(storyPath)).replace("</pic:spPr>", `<a:effectLst>${effect}</a:effectLst></pic:spPr>`)));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const expected of reference.cases) it(`renders direct DOCX story soft edges on both pages: ${expected.name}`, async () => {
  const input = storyInput(expected.story, expected.mode);
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const source = decodePng([...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (const [index, recorded] of expected.pages.entries()) {
    const display = pdf.getPage(index).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    assert.deepEqual([image.width, image.height], [recorded.width, recorded.height]);
    for (const [i, value] of recorded.matrix.entries())
      assert.ok(Math.abs(image.matrix[i]! - value) <= 0.051, `picture matrix ${i}: ${image.matrix[i]} vs ${value}`);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), recorded.text);
    for (const [glyph, position] of [[display.glyphs[0]!, recorded.before], [display.glyphs.find(glyph => glyph.unicode === "A")!, recorded.after]] as const) {
      assert.ok(Math.abs(glyph.matrix[4] - position[0]!) <= 0.051, `text x: ${glyph.matrix[4]} vs ${position[0]}`);
      assert.ok(Math.abs(glyph.baselineY - position[1]!) <= 0.001, `text baseline: ${glyph.baselineY} vs ${position[1]}`);
    }
    if (["plain", "empty", "zero"].includes(expected.mode)) assert.deepEqual(image.decodedRgba, source.data, "controls keep source RGB and alpha exactly");
    for (const {x, y, rgba} of recorded.samples) for (const [channel, value] of rgba.entries()) {
      // Check alpha at color transitions; interpolation there differs between renderers.
      // Interior RGB is unchanged, and RGB under fully transparent pixels is invisible.
      if (channel < 3 && (rgba[3] === 0 || x === Math.floor(image.width / 2) || y === Math.floor(image.height / 2))) continue;
      const actual = image.decodedRgba![(y * image.width + x) * 4 + channel]!;
      assert.ok(Math.abs(actual - value) <= (channel === 3 ? expected.story === "alpha" ? 2 : 1 : 2), `sample ${x},${y} channel ${channel}: ${actual} vs ${value}`);
    }
  }
});

it("keeps different radii independent when both stories reference the same bitmap", async () => {
  const entries = readZipArchiveEntries(storyInput("header", "two"));
  const footer = readZipArchiveEntries(storyInput("footer", "four"));
  for (const path of ["word/audit-footer.xml", "word/_rels/audit-footer.xml.rels"]) entries.set(path, footer.get(path)!);
  const encode = (text: string) => new TextEncoder().encode(text);
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("<w:pgSz", '<w:footerReference w:type="default" r:id="footer"/><w:pgSz')));
  entries.set("word/_rels/document.xml.rels", encode(new TextDecoder().decode(entries.get("word/_rels/document.xml.rels")).replace("</Relationships>", '<Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="audit-footer.xml"/></Relationships>')));
  const files = new Map([["/input.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < 2; index++) {
    const images = pdf.getPage(index).evaluateDisplayList().images;
    assert.equal(images.length, 2);
    for (const [i, name] of ["story-softedge-header-two", "story-softedge-footer-four"].entries()) {
      const image = images[i]!, expected = reference.cases.find(item => item.name === name)!.pages[index]!;
      for (const {x, y, rgba} of expected.samples)
        assert.ok(Math.abs(image.decodedRgba![(y * image.width + x) * 4 + 3]! - rgba[3]!) <= 1, `${name} alpha at ${x},${y}`);
    }
  }
});

for (const mode of ["command", "budget", "cancel", "publish"] as const) it(`keeps story soft-edge publication and cleanup intact: ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("soft-edge publication failure");
  const input = storyInput("alpha", "two"), previous = new TextEncoder().encode("previous PDF"), scratch = new Set<FuseFileHandle>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    if (mode === "command") {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
      assert.equal(pdf.pageCount, 2);
      const image = pdf.getPage(1).evaluateDisplayList().images[0]!;
      assert.deepEqual([image.width, image.height], [200, 100]);
      assert.equal(image.decodedRgba![(50 * 200 + 40) * 4 + 3], 195, "transparent-hole boundary fade");
    } else {
      await assert.rejects(runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, ...io}), error => mode === "budget" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
