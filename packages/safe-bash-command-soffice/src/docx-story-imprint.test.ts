import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// LibreOffice WASM 24.8.8, converter 2.7.2 (d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1): black relief glyphs precede white foreground, offset 0.3pt left/up.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["header", "footer"] as const)
for (const variant of route === "file" || route === "async" ? ["direct", "reset"] : ["plain", "direct", "off", "inherited", "reset", "small"]) {
  it(`preserves ${kind} imprint ${variant} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-imprint/imprint-context-next-${kind}-${variant}.docx`, import.meta.url)));
    const page = (await convert(input, route)).getPage(0), display = page.evaluateDisplayList();
    const story = display.glyphs.filter(g => g.actualText !== "" && (kind === "header" ? g.baselineY > 730 : g.baselineY < 70));
    assert.equal(story.map(g => g.unicode).join(""), "Before HH HH After");
    const active = ["direct", "inherited", "small"].includes(variant);
    assert.equal(display.paths.length, 0);
    const relief = display.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
    assert.equal(relief.length, active ? 4 : 0);
    const target = story.slice(7, 12).filter(g => g.unicode === "H");
    for (const glyph of target) {
      assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
      assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
      assert.deepEqual(glyph.color, active ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
    }
    for (const [index, glyph] of relief.entries()) {
      assert.deepEqual(Object.values(glyph.color).map(v => Math.round(v * 255)), [0,0,0]);
      assert.equal(glyph.unicode, target[index]!.unicode);
      assert.equal(glyph.fontSize, target[index]!.fontSize);
      const path = glyph.outline!;
      assert.ok(display.operations!.findIndex(op => op.value === glyph) < display.operations!.findIndex(op => op.value === target[index]), "relief paints before foreground");
      const foreground = target[index]!.outline!;
      const offset = -0.3;
      assert.equal(path.segments.length, foreground.segments.length);
      for (const [i, segment] of path.segments.entries()) {
        const original = foreground.segments[i]!;
        for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
          if (key in segment && key in original) {
            const actual = (segment as unknown as Record<string, number>)[key]!;
            const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
            assert.ok(Math.abs(actual - expected) < 0.001);
          }
        }
      }
    }
    assert.ok([...story.slice(0, 7), ...story.slice(12)].every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0), "following plain text stays black");
    const body = display.glyphs.filter(g => g.actualText !== "" && !story.includes(g));
    assert.equal(body.map(g => g.unicode).join(""), "Before X AfterSecond body paragraph.");
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(story: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/header.xml": encode(`<w:hdr xmlns:w="${namespace}">${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr xmlns:w="${namespace}">${story}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer"].map(name => `<Relationship Id="${name}" Type="${relationships}/${name}" Target="${name}.xml"/>`).join("")}</Relationships>`)
  });
}

for (const route of ["command", "sync"] as const) {
  it(`keeps adjacent imprint states and inherited resets distinct (${route})`, async () => {
    const styles = '<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:imprint/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr><w:imprint/></w:rPr></w:style>';
    const source = document(`<w:p>${run("H")}${run("H", '<w:imprint/>')}${run("H")}${run("H", '<w:rStyle w:val="Base"/>')}${run("H", '<w:rStyle w:val="Child"/>')}${["0", "false", "off"].map(value => run("H", `<w:rStyle w:val="Base"/><w:imprint w:val="${value}"/>`)).join("")}</w:p>`, styles);
    const {glyphs, paths} = (await convert(source, route)).getPage(0).evaluateDisplayList();
    assert.equal(paths.length, 0);
    assert.equal(glyphs.filter(g => g.actualText === "" && g.unicode.trim()).length, 6);
    assert.deepEqual(glyphs.filter(g => g.actualText !== "" && g.unicode === "H").map(g => g.color.r), [0, 1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0]);
    assert.equal(glyphs.filter(g => g.actualText !== "" && g.unicode !== "H").map(g => g.unicode).join(""), "Body");
  });
  it(`keeps imprint geometry through tracking, kerning, scaling, wrapping and tables (${route})`, async () => {
    const story = (effect: string) => `<w:p>${run("Before ")}${run("HAV ".repeat(8), `<w:w w:val="150"/><w:spacing w:val="20"/><w:kern w:val="0"/><w:position w:val="-4"/>${effect}`)}${run("After")}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr><w:p>${run("HH", effect)}</w:p></w:tc></w:tr></w:tbl>`;
    const actual = (await convert(document(story('<w:imprint/>')), route)).getPage(0).evaluateDisplayList();
    const plain = (await convert(document(story("")), route)).getPage(0).evaluateDisplayList();
    const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, matrix: g.matrix, size: g.fontSize, font: g.fontName, width: g.advanceWidth, outline: g.outline?.segments});
    assert.deepEqual(actual.glyphs.filter(g => g.actualText !== "").map(geometry), plain.glyphs.map(geometry));
    assert.deepEqual(actual.paths, plain.paths);
    const relief = actual.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
    assert.equal(relief.length, 52);
    const target = actual.glyphs.filter(g => g.actualText !== "" && ["H", "A", "V"].includes(g.unicode));
    for (const glyph of relief) {
      const path = glyph.outline!;
      const first = path.segments[0]!;
      assert.ok(target.some(g => {
        const original = g.outline?.segments[0];
        return original && "x" in original && "x" in first && "y" in original && "y" in first && Math.abs(first.x - original.x + 0.3) < 0.001 && Math.abs(first.y - original.y - 0.3) < 0.001;
      }));
    }
  });
}
for (const route of ["command", "sync"] as const)
it(`keeps engraving color and precedence over outline and shadow (${route})`, async () => {
  const story = (extra: string) => `<w:p>${run("HH", '<w:imprint/><w:color w:val="CC0000"/>' + extra)}${run("After")}</w:p>`;
  const plainRelief = (await convert(document(story("")), route)).getPage(0).evaluateDisplayList();
  const combined = (await convert(document(story("<w:outline/><w:shadow/>")), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(combined, plainRelief);
  assert.equal(combined.paths.length, 0);
  const relief = combined.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(relief.length, 4);
  assert.ok(relief.every(glyph => Object.values(glyph.color).every(value => Math.abs(value - 192 / 255) < 0.00001)));
  assert.ok(combined.glyphs.filter(g => g.actualText !== "" && g.unicode === "H").every(g => g.color.r === 0.8 && g.color.g === 0 && g.color.b === 0));
});
for (const kind of ["header", "footer"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} imprint conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-imprint/imprint-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("imprint storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "imprint paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
