import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"';
const document = (body: string, fill: string, columns = 1, properties = "") => createStoredZipArchive({
  ...(body.includes("draw:image") ? {"image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})} : {}),
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
    <style:style style:name="P" style:family="paragraph"><style:paragraph-properties ${fill} ${properties}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
    <style:style style:name="Clear" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
    <style:style style:name="Red" style:family="paragraph" style:parent-style-name="P"><style:paragraph-properties fo:background-color="#ff0000"/></style:style>
    <style:style style:name="Highlight" style:family="text"><style:text-properties fo:background-color="#00ff00"/></style:style>
    </office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="200pt" fo:page-height="120pt" fo:margin="10pt"><style:columns fo:column-count="${columns}" fo:column-gap="20pt"/></style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
});
const blue = 'fo:background-color="#ccddff"';
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally {await fs.destroy();}
}
function bounds(path: Awaited<ReturnType<typeof convert>>[number]["paths"][number]) {
  const points = path.segments.flatMap(s => s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}
for (const columns of [1, 2]) it(`splits a continuous wrapped paragraph at each page and ${columns}-column boundary`, async () => {
  const body = `<text:p text:style-name="P">${"Wrap words ".repeat(80)}</text:p><text:p text:style-name="Clear">After</text:p>`;
  const marked = await convert(document(body, blue, columns)), plain = await convert(document(body, "", columns));
  assert.ok(marked.length > 1);
  assert.equal(marked.length, plain.length);
  for (const [index, page] of marked.entries()) {
    assert.deepEqual(page.glyphs, plain[index]!.glyphs);
    const filled = new Set(page.glyphs.filter(g => g.unicode === "W").map(g => columns === 1 || g.matrix[4] < 100 ? 0 : 1));
    assert.equal(page.paths.length, filled.size, "one fill per occupied column on this page");
    for (const [column, path] of page.paths.entries()) {
      const [left, bottom, right, top] = bounds(path);
      assert.ok(Math.abs(left! - (column === 0 ? 9.95 : 109.95)) < 1e-6);
      assert.ok(Math.abs(right! - (columns === 1 || column === 1 ? 189.95 : 89.95)) < 1e-6);
      assert.ok(bottom! >= 9.95 && top! <= 110.05);
      assert.equal(page.operations?.[0]?.kind, "path");
    }
  }
});
it("resets same-color and changed-color paragraphs without filling following plain text (file API)", async () => {
  const body = '<text:p text:style-name="P">A<text:line-break/>B</text:p><text:p text:style-name="P">C<text:line-break/>D</text:p><text:p text:style-name="Red">E</text:p><text:p text:style-name="Clear">After</text:p>';
  const pages = await convert(document(body, blue), "file");
  const paths = pages.flatMap(p => p.paths);
  assert.equal(paths.length, 3);
  assert.deepEqual(paths.map(p => p.fillColor), [{r: 0.8, g: 221 / 255, b: 1}, {r: 0.8, g: 221 / 255, b: 1}, {r: 1, g: 0, b: 0}]);
  const last = pages.at(-1)!;
  for (const glyph of last.glyphs.slice(-5))
    assert.ok(last.paths.every(p => glyph.baselineY < bounds(p)[1]! || glyph.baselineY > bounds(p)[3]!));
});
it("extends below text and highlights while preserving paragraph padding and all borders", async () => {
  const body = '<text:p text:style-name="P"><text:span text:style-name="Highlight">A</text:span><text:line-break/>B<draw:frame text:anchor-type="as-char" svg:width="8pt" svg:height="8pt"><draw:image xlink:href="image.png"/></draw:frame><text:line-break/>C</text:p>';
  const marked = (await convert(document(body, blue, 1, 'fo:border="2pt solid #0000ff" fo:padding="3pt"')))[0]!;
  const plain = (await convert(document(body, "", 1, 'fo:border="2pt solid #0000ff" fo:padding="3pt"')))[0]!;
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.images.length, 1);
  assert.deepEqual(marked.images, plain.images);
  assert.deepEqual(marked.paths.slice(1), plain.paths);
  assert.deepEqual(marked.operations?.slice(1), plain.operations, "all foreground painting retains its exact order");
  assert.equal(marked.operations?.[0]?.kind, "path");
  const rect = bounds(marked.paths[0]!);
  assert.ok(marked.glyphs.every(g => g.baselineY > rect[1]! && g.baselineY < rect[3]!));
});
for (const failure of ["storage", "cancel", "none"] as const) it(`bounds fill extensions and keeps output atomic on ${failure}`, async t => {
  const body = `<text:p text:style-name="P">${Array.from({length: 25}, () => "Line").join("<text:line-break/>")}</text:p>`;
  const input = document(body, blue), previous = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const slots = new Set<number>(), patched = new Set<number>(), write = PagedStorage.prototype.write;
  let largest = 0, pendingSlots = 0, updates = 0;
  const reason = new Error("cancel paragraph fill extension");
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.8666666666666667 1 rg")) pendingSlots = 2;
    if (slots.has(position)) {
      assert.equal(bytes.length, 32);
      patched.add(position); updates++;
      await this.prepare();
      if (failure === "storage" && updates === 2) throw new Error("fill extension storage failure");
      if (failure === "cancel") controller.abort(reason);
    } else if (pendingSlots && bytes.length === 32) {
      slots.add(position); pendingSlots--;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const run = async () => createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "cancel") await assert.rejects(run, error => error === reason);
    else assert.equal((await run()).exitCode, failure === "none" ? 0 : 1, diagnostic);
    if (failure === "storage") assert.ok(diagnostic.includes("fill extension storage failure"));
    assert.ok(patched.size > 0, "failure is injected while extending an existing polygon");
    assert.ok(largest <= 16384);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    else {
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(patched.size, pdf.pageCount * 2, "only two coordinates are patched per page, independent of line count");
      assert.ok(updates > patched.size, "line extensions reuse storage rather than appending polygons");
      for (let page = 0; page < pdf.pageCount; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().paths.length, 1);
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});
