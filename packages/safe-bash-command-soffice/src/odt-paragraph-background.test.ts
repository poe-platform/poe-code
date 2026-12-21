import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:paragraph-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function bounds(path: Awaited<ReturnType<typeof convert>>["paths"][number]) {
  const points = path.segments.flatMap(segment => segment.kind === "rect"
    ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
    : segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : []);
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)),
    Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
}

const recorded = JSON.parse(await readFile(new URL("./fixtures/odt-paragraph-fill-grid/reference.json", import.meta.url), "utf8")) as {
  cases: {name: string; text: string; bounds: number[]; fontSize: number; glyphX: number[]; glyphY: number[]}[];
};
for (const sample of recorded.cases) it(`matches recorded continuous paragraph fill edges: ${sample.name}`, async () => {
  const pages = [];
  for (const enabled of [false, true]) pages.push(await convert(new Uint8Array(await readFile(new URL(
    `./fixtures/odt-paragraph-fill-grid/${sample.name}-${enabled ? "True" : "False"}.odt`, import.meta.url))), "command"));
  const [plain, marked] = pages;
  assert.ok(plain && marked);
  assert.deepEqual(marked.glyphs, plain.glyphs, "all font, glyph, color and layout state is unchanged");
  assert.equal(plain.paths.length, 0);
  assert.equal(marked.paths.length, 1);
  assert.deepEqual(marked.paths[0]!.fillColor, {r: 204 / 255, g: 221 / 255, b: 1});
  const [left, bottom, right, top] = bounds(marked.paths[0]!);
  const actual = [left!, marked.height - top!, right!, marked.height - bottom!];
  actual.forEach((value, index) => assert.ok(Math.abs(value - sample.bounds[index]!) < 1e-6,
    `edge ${index}: ${value} != ${sample.bounds[index]}`));
  assert.equal(marked.glyphs.map(glyph => glyph.unicode).join(""), sample.text);
  assert.equal(marked.glyphs.length, sample.glyphX.length);
  marked.glyphs.forEach((glyph, index) => {
    assert.equal(glyph.fontSize, sample.fontSize);
    assert.ok(Math.abs(glyph.matrix[4] - sample.glyphX[index]!) < 0.0001);
    assert.ok(Math.abs(marked.height - glyph.baselineY - sample.glyphY[index]!) < 0.0001);
  });
});

{
  it(`preserves supplied multiline paragraph shading (command)`, async () => {
    const marked = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-layout-paragraph-background.odt", import.meta.url))), "command");
    const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-layout-plain.odt", import.meta.url))), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    assert.equal(marked.paths.length, 1, "one opaque fill has no internal anti-aliased edges");
    const rects = marked.paths.map(p => {
      assert.deepEqual(p.fillColor, {r: 1, g: 1, b: 0});
      return bounds(p);
    });
    assert.ok(rects.every(r => Math.abs(r[0]! - 53.95) < 1e-6 && Math.abs(r[2]! - r[0]! - 504) < 1e-6));
    assert.ok(Math.abs(marked.height - Math.max(...rects.map(r => r[3]!)) - 53.95) < 0.15);
    assert.ok(Math.abs(marked.height - Math.min(...rects.map(r => r[1]!)) - 81.55) < 0.15);
  });
  for (const [name, margins, parentMargins, defaultMargins, left, right] of [
    ["left only", 'fo:margin-left="0.5in"', "", "", 89.95, 557.95],
    ["right only", 'fo:margin-right="1in"', "", "", 53.95, 485.95],
    ["both", 'fo:margin-left="0.5in" fo:margin-right="1in"', "", "", 89.95, 485.95],
    ["inherited", "", 'fo:margin-left="0.5in" fo:margin-right="1in"', "", 89.95, 485.95],
    ["zero reset", 'fo:margin-right="0pt"', 'fo:margin-right="1in"', "", 53.95, 557.95],
    ["default", "", "", 'fo:margin-right="1in"', 53.95, 485.95],
    ["default zero reset", 'fo:margin-right="0pt"', "", 'fo:margin-right="1in"', 53.95, 557.95],
  ] as const) it(`keeps multiline shading inside ${name} margins (command)`, async () => {
    // Recorded LibreOffice WASM 24.8.8.0.0 bounds for the margin controls.
    const body = '<text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p><text:p>After</text:p>';
    const styles = (paint: string) => style("Parent", "paragraph", `${parentMargins} ${paint}`) +
      style("Child", "paragraph", margins, "Parent") +
      `<style:default-style style:family="paragraph"><style:paragraph-properties ${defaultMargins}/></style:default-style>`;
    const marked = await convert(document(body, styles('fo:background-color="#ffff00"')), "command");
    const plain = await convert(document(body, styles("")), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs, "all glyphs and following text keep their positions");
    assert.equal(marked.glyphs.map(glyph => glyph.unicode).join(""), "AlphaBetaAfter");
    assert.equal(plain.paths.length, 0);
    const rects = marked.paths.map(path => {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      return bounds(path);
    });
    assert.equal(rects.length, 1, "only Alpha and Beta receive continuous paragraph shading");
    for (const rect of rects) {
      assert.ok(Math.abs(rect[0]! - left) < 1e-6, `left edge ${rect[0]} != ${left}`);
      assert.ok(Math.abs(rect[2]! - right) < 1e-6, `right edge ${rect[2]} != ${right}`);
      assert.ok(rect[1]! > marked.glyphs.at(-1)!.baselineY, "After stays unfilled");
    }
  });
  it(`inherits paragraph shading through legacy transparency without moving text (command)`, async () => {
    const body = '<text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p><text:p text:style-name="Off">Clear</text:p><text:p>After</text:p>';
    const styles = (paint: string) => style("Parent", "paragraph", paint) + style("Child", "paragraph", "", "Parent") + style("Off", "paragraph", 'fo:background-color="transparent"', "Parent");
    const marked = await convert(document(body, styles('fo:background-color="#123456"')), "command");
    const plain = await convert(document(body, styles("")), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    assert.ok(marked.paths.length > 0);
    for (const path of marked.paths) assert.deepEqual(path.fillColor, {r: 18 / 255, g: 52 / 255, b: 86 / 255});
    for (const glyph of marked.glyphs) {
      const covered = marked.paths.some(p => bounds(p)[1]! < glyph.baselineY && bounds(p)[3]! > glyph.baselineY);
      assert.equal(covered, glyph.baselineY > marked.glyphs.at(-1)!.baselineY);
    }
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves shaded paragraph source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Strike">Body<text:line-break/>Second</text:p>', style("Strike", "paragraph", 'fo:background-color="#000000"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel shaded paragraph conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("uses default paragraph shading across wrapped lines with separate character paint", async () => {
  const body = `<text:p>${"Wrap ".repeat(100)}<text:span text:style-name="Highlight">MARK</text:span></text:p><text:p text:style-name="Off">Clear</text:p>`;
  const styles = (paint: string) => `<style:default-style style:family="paragraph"><style:paragraph-properties ${paint}/></style:default-style>` + style("Off", "paragraph", 'fo:background-color="transparent"') + '<style:style style:name="Highlight" style:family="text"><style:text-properties fo:background-color="#ff0000"/></style:style>';
  const marked = await convert(document(body, styles('fo:background-color="#000000"')), "command");
  const plain = await convert(document(body, styles("")), "command");
  assert.deepEqual(marked.glyphs, plain.glyphs);
  const black = marked.paths.filter(p => p.fillColor?.r === 0 && p.fillColor.g === 0 && p.fillColor.b === 0);
  const red = marked.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 0 && p.fillColor.b === 0);
  assert.equal(black.length, 2, "wrapped paragraph and separate inherited paragraph each own a fill");
  assert.deepEqual(red, plain.paths);
  const clear = marked.glyphs.at(-1)!;
  assert.ok(black.some(p => bounds(p)[1]! < clear.baselineY && bounds(p)[3]! > clear.baselineY));
});

it("keeps paragraph borders and character highlights separate from the fill grid", async () => {
  const body = '<text:p text:style-name="Border"><text:span text:style-name="Highlight">MARK</text:span></text:p>';
  const styles = (fill: string) => style("Border", "paragraph", `fo:border="2pt solid #0000ff" fo:padding="6pt" ${fill}`)
    + '<style:style style:name="Highlight" style:family="text"><style:text-properties fo:background-color="#ff0000" fo:color="#123456"/></style:style>';
  const plain = await convert(document(body, styles("")), "command");
  const marked = await convert(document(body, styles('fo:background-color="#ccddff"')), "command");
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.paths.length, plain.paths.length + 1);
  assert.deepEqual(marked.paths.slice(1), plain.paths, "borders and highlights retain their exact geometry and color");
});

for (const failure of ["storage", "cancel", "none"] as const)
it(`keeps paragraph fill writes bounded and releases scratch on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-paragraph-fill-grid/fill-54-12-1-True.odt", import.meta.url)));
  const previous = encode("previous PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
  let injected = false, largest = 0, opened = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largest = Math.max(largest, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.8666666666666667 1 rg")) {
      await this.prepare();
      injected = true;
      if (failure === "storage") throw new Error("paragraph fill storage failed");
      if (failure === "cancel") controller.abort();
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    let diagnostic = "";
    const run = async () => createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (failure === "cancel") await assert.rejects(run, {name: "AbortError"});
    else assert.equal((await run()).exitCode, failure === "none" ? 0 : 1);
    if (failure === "storage") assert.ok(diagnostic.includes("paragraph fill storage failed"));
    assert.ok(injected && opened > 0);
    assert.ok(largest <= 16384, `largest write: ${largest}`);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});
