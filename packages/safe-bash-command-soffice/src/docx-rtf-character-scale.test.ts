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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-character-scale/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-rtf-character-scale/wasm.json", import.meta.url), "utf8")) as {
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
// RTF charscalex is a percentage; an absent control leaves the default at 100.
function scale(properties: string): number {
  const control = properties.split("\\").find(value => value.startsWith("charscalex"));
  return control === undefined ? 100 : Number.parseInt(control.slice(10), 10);
}
function scopedRun(output: Uint8Array, text: string, expected: number) {
  const rtf = decode(output), at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing scoped text: ${text}`);
  const start = rtf.lastIndexOf("{", at), delimiter = rtf.indexOf(" ", start);
  assert.ok(delimiter < at && rtf.indexOf("}", start) >= at + text.length, `text outside run group: ${text}`);
  const properties = rtf.slice(start + 1, delimiter);
  assert.equal(scale(properties), expected, text);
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

for (const row of recorded.cases) it(`retains recorded WASM RTF character scaling: ${row.name}`, async () => {
  const source = fixture(row.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels, "recorded reference RTF reread matches direct DOCX at 144/288 DPI");
  const output = await convert(source);
  scopedRun(output, "ABCDEF", scale(row.referenceRun));
  const actual = letters(output), target = actual.filter(letter => letter.region === row.region);
  assert.equal(target.map(letter => letter.text).join(""), "ABCDEF");
  assert.ok(decode(output).includes("Arial;"));
  for (const letter of actual) assert.deepEqual([letter.font, letter.size, letter.color, letter.kern], [1, 18, 0x3466a3, false]);
  if (row.region !== "body") assert.equal(actual.filter(letter => letter.region === "body").map(letter => letter.text).join(""), "Body");
  else assert.equal(actual.filter(letter => letter.region === "header").map(letter => letter.text).join(""), "Header");
});

for (const inherited of [undefined, 70, 130]) it(`scopes inherited scaling, direct resets and mixed transitions in all stories (${inherited})`, async () => {
  const cases = [
    ["Before", "", inherited ?? 100, false, 0],
    ["Inherited", '<w:rStyle w:val="Child"/>', 70, true, -20],
    ["Same", '<w:rStyle w:val="Child"/><w:w w:val="70"/>', 70, true, -20],
    ["Expanded", '<w:rStyle w:val="Child"/><w:w w:val="130"/><w:spacing w:val="40"/>', 130, true, 40],
    ["Reset", '<w:rStyle w:val="Child"/><w:w w:val="100"/><w:spacing w:val="0"/><w:kern w:val="0"/>', 100, false, 0],
    ["Compressed", '<w:w w:val="70"/>', 70, false, 0],
    ["After", "", inherited ?? 100, false, 0]
  ] as const;
  const source = document(region => `<w:p>${inherited === 130 ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${cases.map(([text, properties]) => run(region + text, properties)).join("")}</w:p>`,
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:color w:val="3466A3"/>${inherited === 70 ? '<w:w w:val="70"/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:w w:val="130"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="character" w:styleId="Compressed"><w:rPr><w:w w:val="70"/><w:spacing w:val="-20"/><w:kern w:val="24"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Compressed"/></w:style>');
  const output = await convert(source);
  for (const region of ["header", "footer", "body"]) for (const [text, , expected, , spacing] of cases) {
    const properties = scopedRun(output, region + text, expected);
    assert.equal(Number(properties.find(value => value.startsWith("expndtw"))?.slice(7) ?? 0), spacing);
    if (text === "Reset") assert.ok(properties.includes("charscalex100"), "explicit normal width survives inherited compression");
  }
  assert.deepEqual(letters(output), ["header", "footer", "body"].flatMap(region => cases.flatMap(([text, , , kern]) =>
    [...region + text].map(text => ({region, text, font: 1, size: 18, color: 0x3466a3, kern})))));
});

it("keeps equivalent split runs at the same scale without changing font size or kerning", async () => {
  const styles = '<w:style w:type="character" w:styleId="Scaled"><w:rPr><w:w w:val="130"/><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/><w:kern w:val="24"/></w:rPr></w:style>';
  const inherited = '<w:rStyle w:val="Scaled"/>', direct = inherited + '<w:w w:val="130"/>';
  const whole = await convert(document(region => `<w:p>${run(region + "AVATAR", inherited)}</w:p>`, styles));
  const split = await convert(document(region => `<w:p>${run(region + "AVA", inherited)}${run("TAR", direct)}</w:p>`, styles));
  assert.deepEqual(letters(split), letters(whole));
  for (const region of ["body", "header", "footer"]) {
    scopedRun(whole, region + "AVATAR", 130);
    scopedRun(split, region + "AVA", 130);
  }
  // Every trailing piece must remain in the same scaled group, whether the
  // retained reader coalesces equivalent runs or emits separate groups.
  const rtf = decode(split);
  for (let at = rtf.indexOf("TAR"); at !== -1; at = rtf.indexOf("TAR", at + 3)) {
    const start = rtf.lastIndexOf("{", at);
    assert.equal(scale(rtf.slice(start + 1, rtf.indexOf(" ", start))), 130);
  }
});

it("retains scaling and logical Unicode letters across bounded storage chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536, `unbounded read: ${size}`); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`); return write.call(this, position, bytes);
  });
  const text = (region: string) => "café🙂".repeat(region === "body" ? 2500 : 700);
  const source = document(region => `<w:p><w:pPr><w:spacing w:line="20" w:lineRule="exact"/></w:pPr>${run(region + text(region), '<w:sz w:val="2"/><w:w w:val="70"/>')}${run("After", '<w:sz w:val="2"/>')}</w:p>`);
  const output = await convert(source);
  const actual = letters(output);
  for (const region of ["header", "footer", "body"]) assert.equal(actual.filter(letter => letter.region === region).map(letter => letter.text).join(""), region + text(region) + "After");
  assert.equal(decode(output).split("\\charscalex70").length - 1, 3);
  assert.ok(reads > 1 && writes > 1);
});

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps scaled RTF export bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = fixture("header-w70"), original = source.slice(), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\charscalex70")) {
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
      scopedRun(output, "ABCDEF", 70);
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
