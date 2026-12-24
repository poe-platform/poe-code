import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-hyperlink-bold/reference.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8 font selections. An
// explicit normal run differs from an absent bold property inside a link.
for (const route of ["command", "sync"] as const) for (const expected of reference)
it(`preserves recorded native hyperlink bold inheritance (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-hyperlink-bold/${expected.id}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const bytes = route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    // Named-style references also paint decoration spaces absent from our
    // unchanged baseline. Keep their complete page paint and authored fonts intact.
    const baseline = expected.baseline?.[route];
    if (baseline) assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display: page.evaluateDisplayList()})).digest("hex")), baseline.paintSha256);
    const pages = baseline?.pages ?? expected.pages, pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, pages.length);
    for (const [page, wanted] of pages.entries()) {
      const display = pdf.getPage(page).evaluateDisplayList();
      const characters = wanted.runs.flatMap(([text, font, size]) => [...String(text)].map(char => [char, font, size]));
      // Preserve these recorded baseline boundaries without claiming reference
      // parity: four unpainted wrap spaces and the outside-link font state.
      const omitted = route === "command" ? wanted.commandOmittedSpaces ?? [] : [];
      for (const index of omitted) assert.equal(characters[index]![0], " ");
      for (const {index, font} of wanted.outsideBaselineFonts ?? []) {
        assert.equal(wanted.ownership[index], null);
        characters[index]![1] = font;
      }
      assert.deepEqual(display.glyphs.flatMap(glyph => [...glyph.unicode].map(char => [char, glyph.fontName, glyph.fontSize])),
        characters.filter((_, index) => !omitted.includes(index)));
      const links = [...display.annotations].sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
      // Same-URI native seams retain the existing per-line annotation count.
      assert.deepEqual(links.map(link => link.uri), wanted.baselineUris ?? wanted.uris);
      assert.deepEqual(display.glyphs.flatMap(glyph => {
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        const uri = links.find(link => x >= link.rect[0] && x <= link.rect[2] && y >= link.rect[1] && y <= link.rect[3])?.uri ?? null;
        return [...glyph.unicode].map(() => uri);
      }), wanted.ownership.filter((_, index) => !omitted.includes(index)));
    }
  } finally {await fs.destroy();}
});
