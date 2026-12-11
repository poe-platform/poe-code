import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const level = (depth: number, marker: string, before = 0) => `<text:list-level-style-bullet text:level="${depth}" text:bullet-char="${marker}"><style:list-level-properties text:space-before="${before}pt" text:min-label-width="18pt"/></text:list-level-style-bullet>`;
const document = (body: string, levels: string, named = false) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>${named ? "" : `<text:list-style style:name="L">${levels}</text:list-style>`}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${named ? `<text:list-style style:name="L">${levels}</text:list-style>` : ""}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) {
  it(`retains each supplied ODT bullet at its authored label/text positions (${route})`, async () => {
    const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-bullet-list.odt", import.meta.url))), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "•Alpha item•Beta item");
    const bullets = glyphs.filter(g => g.unicode === "•");
    assert.equal(bullets.length, 2);
    for (const bullet of bullets) assert.ok(Math.abs(bullet.matrix[4] - 54.1) < 0.2);
    for (const start of glyphs.filter(g => g.unicode === "A" || g.unicode === "B")) {
      assert.ok(Math.abs(start.matrix[4] - 72.1) < 0.2);
      assert.ok(bullets.some(b => b.baselineY === start.baselineY));
    }
  });

  it(`uses changed and nested bullet styles once per item, leaving ordinary paragraphs alone (${route})`, async () => {
    const input = document('<text:p>Before</text:p><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>Outer</text:p><text:p>Continued</text:p><text:list><text:list-item><text:p>Inner</text:p></text:list-item></text:list><text:p>Resumed</text:p></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>', level(1, "–") + level(2, "◦", 18), true);
    const glyphs = await convert(input, route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeHeader–OuterContinued◦InnerResumed–NextAfter");
    const starts = ["B", "H", "–", "O", "C", "◦", "I", "R", "N", "A"];
    const expected = [54, 72, 54, 72, 72, 72, 90, 72, 72, 54];
    for (const [i, char] of starts.entries()) assert.ok(Math.abs(glyphs.find(g => g.unicode === char)!.matrix[4] - expected[i]!) < 0.02, char);
  });
}

it("keeps wrapped lines at the text indent and renders empty list items", async () => {
  const words = Array(45).fill("wrapping").join(" ");
  const glyphs = await convert(document(`<text:list text:style-name="L"><text:list-item><text:p/></text:list-item><text:list-item><text:p>${words}</text:p></text:list-item></text:list>`, level(1, "•")), "command");
  assert.equal(glyphs.filter(g => g.unicode === "•").length, 2);
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) { if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []); lines.get(glyph.baselineY)!.push(glyph); }
  assert.ok(lines.size > 3);
  for (const line of [...lines.values()].slice(2)) assert.ok(Math.abs(line[0]!.matrix[4] - 72) < 0.02);
});

it("uses label-alignment indentation and preserves inline styles after a bullet entity", async () => {
  const levels = '<text:list-level-style-bullet text:level="1" text:bullet-char="&#x25E6;"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="36pt" fo:text-indent="-18pt" fo:margin-left="36pt"/></style:list-level-properties></text:list-level-style-bullet>';
  const glyphs = await convert(document('<text:list text:style-name="L"><text:list-item><text:p><text:span text:style-name="Bold">Align</text:span>ed</text:p></text:list-item></text:list>', levels), "command");
  assert.equal(glyphs.map(g => g.unicode).join(""), "◦Aligned");
  assert.equal(glyphs[0]!.matrix[4], 72);
  assert.equal(glyphs[1]!.matrix[4], 90);
  assert.ok(glyphs.slice(1, 6).every(g => g.fontName === "Helvetica-Bold"));
  assert.ok(glyphs.slice(6).every(g => g.fontName === "Helvetica"));
});

for (const failure of ["input limit", "output limit", "cancel", "invalid indent"] as const) {
  it(`preserves ODT source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:list text:style-name="L"><text:list-item><text:p>Item</text:p></text:list-item></text:list>', failure === "invalid indent" ? '<text:list-level-style-bullet text:level="1" text:bullet-char="•"><style:list-level-properties text:min-label-width="bad"/></text:list-level-style-bullet>' : level(1, "•"));
    const previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel ODT list");
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() { if (failure === "cancel") controller.abort(reason); }}, stderr: {async write() {}}});
      if (failure === "invalid indent") assert.equal((await run()).exitCode, 1);
      else await assert.rejects(run, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally { await fs.destroy(); }
  });
}
