import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFBool, PDFDict, PDFDocument, PDFName} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-linked-empty-lines/reference.json" with {type: "json"};

// Actual Matbee 2.7.2 / LibreOffice WASM 24.8.8 selection rectangles.
// Recorded pristine paint is independent of the reference selection geometry.
// The five existing placement residuals below keep their original glyph origins.
for (const route of ["command", "sync"] as const) for (const expected of reference)
it(`selects only source-owned empty DOCX lines (${expected.id}, ${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-linked-empty-lines/${expected.input}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", expected.format, "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const output = route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf");
    const pdf = PdfDocument.load(output), independent = await PDFDocument.load(output);
    assert.equal(pdf.pageCount, expected.pages.length);
    assert.equal(independent.catalog.has(PDFName.of("StructTreeRoot")), expected.format !== "pdf");
    if (expected.format !== "pdf") assert.equal(independent.catalog.lookup(PDFName.of("MarkInfo"), PDFDict)
      .lookup(PDFName.of("Marked"), PDFBool).asBoolean(), true);
    for (let page = 0; page < pdf.pageCount; page++) {
      const current = pdf.getPage(page), display = current.evaluateDisplayList(), baseline = expected.pages[page]!;
      const before = baseline.before[route];
      assert.equal(createHash("sha256").update(current.getRawContentStream()).digest("hex"), before.contentSHA256,
        "adding selection must not change any painted content operator");
      assert.deepEqual(display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color, g.matrix, g.bbox]), before.glyphs);
      const links = display.annotations.map(({uri, rect}) => ({uri, rect})).sort((a, b) => b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
      assert.equal(links.length, baseline.links.length, "reference annotation count, including empty selections");
      for (const [index, link] of links.entries()) {
        const wanted = baseline.links[index]!;
        assert.equal(link.uri, wanted.uri);
        for (const edge of [0, 2]) assert.ok(Math.abs(link.rect[edge]! - wanted.rect[edge]!) < 0.001,
          `page ${page}, annotation ${index}, horizontal edge ${edge}`);
      }
      // Separate native ranges remain separate even when their URI is equal.
      // Existing visible bands may be contained by a legitimate interior union.
      for (const previous of before.links) assert.ok(links.some(link => link.uri === previous.uri
        && link.rect[0] <= previous.rect[0]! + 0.001 && link.rect[1] <= previous.rect[1]! + 0.001
        && link.rect[2] >= previous.rect[2]! - 0.001 && link.rect[3] >= previous.rect[3]! - 0.001));
      if (["linked-empty-double-spacing", "linked-empty-exact-30pt", "linked-atleast30", "two-interior-double", "two-interior-exact30"].includes(expected.id)) {
        // The new empty band uses the authored line box. Existing visible
        // selection bands still differ from the full recorded reference.
        assert.deepEqual([links[0], links[2]], before.links);
        for (const edge of [1, 3]) assert.ok(Math.abs(links[1]!.rect[edge]! - baseline.links[1]!.rect[edge]!) < 0.001,
          `empty annotation vertical edge ${edge}`);
      } else if (["leading-double", "leading-exact30", "leading-atleast30"].includes(expected.id)) {
        assert.deepEqual(links[1], before.links[0]);
        assert.ok(Math.abs(links[0]!.rect[3] - baseline.links[0]!.rect[3]!) < 0.001);
        // The existing initial auto line uses an 11pt fallback: its natural
        // box and the next baseline are 1.15pt short. Keep that layout intact.
        const residual = expected.id === "leading-double" ? 1.15 : 0;
        assert.ok(Math.abs(links[0]!.rect[1] - baseline.links[0]!.rect[1]! - residual) < 0.001,
          "first empty selection uses its natural or fixed-height line box");
      } else if (expected.id === "leading-empty-owned") {
        // The initial line is already 1.15pt short on both routes. Select its
        // existing line box without moving the following painted line.
        assert.deepEqual(links[1], before.links[0]);
        assert.ok(Math.abs(links[0]!.rect[3] - baseline.links[0]!.rect[3]!) < 0.001);
        assert.equal(links[0]!.rect[1], before.links[0]!.rect[3]);
      } else if (expected.id === "split-same-uri-empty-owned" && route === "command") {
        // This route has the same existing shortened empty-line placement.
        assert.deepEqual([links[0], links[2]], before.links);
        assert.equal(links[1]!.rect[3], before.links[0]!.rect[1]);
        assert.equal(links[1]!.rect[1], before.links[1]!.rect[3]);
      } else if ((expected.id === "unlinked-blank-line" || expected.id === "unlinked-blank-line-tagged") && route === "command") {
        assert.deepEqual(links, before.links, "unowned empty line must not acquire selection or move existing bands");
      } else for (const [index, link] of links.entries()) for (const edge of [1, 3]) {
        assert.ok(Math.abs(link.rect[edge]! - baseline.links[index]!.rect[edge]!) < 0.001,
          `page ${page}, annotation ${index}, vertical edge ${edge}`);
      }
    }
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancellation"]) it(`keeps linked-empty input and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-linked-empty-lines/linked-blank-line.docx", import.meta.url)));
  const previous = Uint8Array.of(91, 92, 93), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});
