import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-body-paragraph-highlight/${name}.docx`, import.meta.url)));
type Route = "sync" | "file" | "async" | "command";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, gitHead
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All 14 original inputs preserve
// "Mix Ab12", 12pt text and origins; complete page pixels equal plain or direct.
const cases = [
  ["plain", false], ["direct", true], ["defaults", false], ["paragraph", true],
  ["paragraph-parent", true], ["character", false], ["character-parent", false],
  ["default-paragraph", true], ["defaults-direct-reset", false], ["paragraph-direct-reset", false],
  ["paragraph-parent-reset", false], ["defaults-paragraph-reset", false],
  ["paragraph-character-reset", true], ["paragraph-character-yellow", true]
] as const;
for (const route of ["sync", "file"] as const) {
  it(`inherits paragraph highlights with measured style precedence (${route})`, async () => {
    const plain = await convert(await fixture("plain"), route), direct = await convert(await fixture("direct"), route);
    assert.equal(plain.paths.length, 0);
    assert.equal(direct.paths.length, 1);
    assert.deepEqual(direct.paths[0]!.fillColor, {r: 1, g: 1, b: 0});
    for (const [name, highlighted] of cases) {
      const display = await convert(await fixture(name), route);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "Mix Ab12");
      assert.deepEqual(display.glyphs, plain.glyphs, `${name}: unchanged text layout and foreground`);
      assert.deepEqual(display.paths, highlighted ? direct.paths : plain.paths, name);
    }
  });

  it(`keeps paragraph highlighting inside the selected runs and paragraphs (${route})`, async () => {
    const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    const paragraph = (body: string, style = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}</w:pPr>${body}</w:p>`;
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph(run("Before"))}${paragraph(run("Yellow ") + run("Reset ", '<w:highlight w:val="none"/>') + run("Yellow"), "Yellow")}${paragraph(run("After"))}</w:body></w:document>`),
      "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Yellow"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style></w:styles>')
    });
    const display = await convert(input, route);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeYellow Reset YellowAfter");
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, 2);
    const boxes = fills.map(path => {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      const points = path.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
      return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    });
    for (const [index, glyph] of display.glyphs.entries()) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY + 2;
      assert.equal(boxes.some(b => x > b[0]! && x < b[2]! && y > b[1]! && y < b[3]!), index >= 6 && index < 13 || index >= 19 && index < 25);
    }
  });
}
for (const route of ["async", "command"] as const) it(`exports inherited highlight and direct resets (${route})`, async () => {
  const inherited = await convert(await fixture("paragraph"), route), reset = await convert(await fixture("paragraph-direct-reset"), route);
  assert.equal(inherited.paths.length, 1);
  assert.deepEqual(inherited.paths[0]!.fillColor, {r: 1, g: 1, b: 0});
  assert.equal(reset.paths.length, 0);
  assert.deepEqual(inherited.glyphs, reset.glyphs);
});

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps inherited body highlight bounded and atomic on ${failure}`, async t => {
  const input = await fixture("paragraph"), previous = encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let opened = 0, written = 0, largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("highlight storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else if (failure === "storage") await assert.rejects(async () => operation, {message: "highlight storage failed"});
    else assert.equal((await operation).exitCode, 0);
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384 && largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
