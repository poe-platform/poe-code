import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-character-spacing/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-rtf-character-spacing/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; region: string; sha256: string; referenceRun: string; referencePixels: unknown; directPixels: unknown}[];
};
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(paragraph: (region: string) => string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph("body")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
async function convert(source: Uint8Array) {
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, original);
  return files.get("/source.rtf")!;
}
// Inspect exact twip controls within the text's own group; do not round to expnd.
function spacing(properties: string): number {
  const control = properties.split("\\").find(value => value.startsWith("expndtw"));
  return control === undefined ? 0 : Number.parseInt(control.slice(7), 10);
}
function scopedRun(output: Uint8Array, text: string, expected: number) {
  const rtf = decode(output), at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing scoped text: ${text}`);
  const start = rtf.lastIndexOf("{", at), delimiter = rtf.indexOf(" ", start);
  assert.ok(delimiter < at && rtf.indexOf("}", start) >= at + text.length, `text outside run group: ${text}`);
  const properties = rtf.slice(start + 1, delimiter);
  assert.equal(spacing(properties), expected, text);
  return properties.split("\\");
}
function letters(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const result: {region: string; text: string; font: number; size: number; color: number; kern: boolean}[] = [];
  let region = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") region = event.active ? event.kind : "body";
    else if (event.kind === "text" && event.value !== "\n") for (const text of event.value) result.push({region, text, font: event.font, size: event.size, color: event.color, kern: event.autoKerning});
    step = parser.next(value);
  }
  return result;
}

for (const row of recorded.cases) it(`retains recorded WASM signed RTF spacing: ${row.name}`, async () => {
  const source = fixture(row.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels, "recorded reference RTF reread matches direct DOCX at 144/288 DPI");
  const output = await convert(source);
  scopedRun(output, "ABCDEF", spacing(row.referenceRun));
  const actual = letters(output), target = actual.filter(letter => letter.region === row.region);
  assert.equal(target.map(letter => letter.text).join(""), "ABCDEF");
  assert.ok(decode(output).includes("Arial;"));
  for (const letter of actual) assert.deepEqual([letter.font, letter.size, letter.color, letter.kern], [1, 18, 0x3466a3, false]);
  if (row.region !== "body") assert.equal(actual.filter(letter => letter.region === "body").map(letter => letter.text).join(""), "Body");
});

for (const inherited of [undefined, 17, -17]) it(`scopes inherited, direct-same, signed overrides and zero resets in all regions (${inherited})`, async () => {
  const cases = [
    ["Before", "", inherited ?? 0, false],
    ["Inherited", '<w:rStyle w:val="Child"/>', 40, true],
    ["Same", '<w:rStyle w:val="Child"/><w:spacing w:val="40"/>', 40, true],
    ["Negative", '<w:rStyle w:val="Child"/><w:spacing w:val="-20"/>', -20, true],
    ["Reset", '<w:rStyle w:val="Child"/><w:spacing w:val="0"/>', 0, true],
    ["FinePositive", '<w:spacing w:val="1"/>', 1, false],
    ["FineNegative", '<w:spacing w:val="-1"/>', -1, false],
    ["After", "", inherited ?? 0, false]
  ] as const;
  const source = document(region => `<w:p>${inherited === -17 ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${cases.map(([text, properties]) => run(region + text, properties)).join("")}</w:p>`,
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="3466A3"/>${inherited === 17 ? '<w:spacing w:val="17"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:spacing w:val="-17"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="character" w:styleId="Expanded"><w:rPr><w:spacing w:val="40"/><w:kern w:val="24"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Expanded"/></w:style>');
  const output = await convert(source);
  for (const region of ["header", "footer", "body"]) for (const [text, , expected] of cases) {
    const properties = scopedRun(output, region + text, expected);
    if (text === "Reset") assert.ok(properties.includes("expndtw0"), "explicit zero survives");
  }
  assert.deepEqual(letters(output), ["header", "footer", "body"].flatMap(region => cases.flatMap(([text, , , kern]) =>
    [...region + text].map(text => ({region, text, font: 1, size: 18, color: 0x3466a3, kern})))));
});

it("retains spacing and logical Unicode letters across bounded storage chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536, `unbounded read: ${size}`); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`); return write.call(this, position, bytes);
  });
  const text = (region: string) => "café🙂".repeat(region === "body" ? 2500 : 700);
  const source = document(region => `<w:p><w:pPr><w:spacing w:line="20" w:lineRule="exact"/></w:pPr>${run(region + text(region), '<w:sz w:val="2"/><w:spacing w:val="-1"/>')}${run("After", '<w:sz w:val="2"/>')}</w:p>`);
  const output = await convert(source);
  const actual = letters(output);
  for (const region of ["header", "footer", "body"]) assert.equal(actual.filter(letter => letter.region === region).map(letter => letter.text).join(""), region + text(region) + "After");
  assert.equal(decode(output).split("\\expndtw-1").length - 1, 3);
  assert.ok(reads > 1 && writes > 1);
});

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps signed RTF export bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = fixture("header-40"), original = source.slice(), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\expndtw40")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.rtf", saved);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.rtf");
      scopedRun(output, "ABCDEF", 40);
      assert.deepEqual(output, await convert(source), "command/file and async outputs must be byte-identical");
    } else {
      if (mode === "storage failure" || mode === "output limit") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    }
    if (!mode.endsWith("limit")) assert.ok(reached);
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
