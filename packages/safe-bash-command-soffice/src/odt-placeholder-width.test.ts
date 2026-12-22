import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-placeholder-pdf/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-placeholder-pdf/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" = "command") {
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  if (route === "bytes") {
    const files = new Map([["/input.odt", input]]), original = input.slice();
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.odt", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function origin(page: Awaited<ReturnType<typeof convert>>, word: string) {
  const text = page.glyphs.map(g => g.unicode).join("");
  assert.ok(text.includes(word), text);
  return page.glyphs[text.indexOf(word)]!.matrix[4];
}
for (const expected of reference.cases) it(`reserves Writer's expanded placeholder width: ${expected.id}`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const page = await convert(input), advance = origin(page, "After") - origin(page, "Before");
  assert.ok(Math.abs(advance - expected.advance) < 0.001, `${advance}pt, expected ${expected.advance}pt`);
  if (expected.id !== "plain") assert.equal(page.glyphs.map(g => g.unicode).join(""), "Before  AfterSecond paragraph.");
  const second = page.glyphs.filter(g => g.baselineY !== page.glyphs[0]!.baselineY);
  const control = await convert(fixture("plain"));
  const appearance = (glyphs: typeof second) => glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix, color: g.color}));
  assert.deepEqual(appearance(second), appearance(control.glyphs.filter(g => g.baselineY !== control.glyphs[0]!.baselineY)));
});
it("keeps expanded placeholder layout identical through file and byte APIs", async () => {
  const input = fixture("empty"), expected = await convert(input);
  for (const route of ["file", "bytes"] as const) assert.deepEqual(await convert(input, route), expected);
});
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function document(label: string, family: string, size: number, field = true, selfClosing = false) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="12pt"/></style:style><style:style style:name="Field" style:family="text"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">Before <text:span text:style-name="Field">${field ? selfClosing ? '<text:placeholder text:placeholder-type="text"/>' : `<text:placeholder text:placeholder-type="text">${escape(label)}</text:placeholder>` : escape(label)}</text:span> After</text:p><text:p text:style-name="Body">Second paragraph.</text:p></office:text></office:body></office:document-content>`)});
}
for (const [label, expansion] of [["Wi", "<Wi>"], ["<Wi>", "<Wi>"], ["", "<>"], ["<<Wi>>", "<<Wi>>"]])
for (const size of [12, 18]) it(`measures ${JSON.stringify(label)} in the inherited proportional font at ${size}pt`, async () => {
  const actual = await convert(document(label!, "Arial", size));
  const literal = await convert(document(expansion!, "Arial", size, false));
  // Visible portions round their origin to a twentieth of a point.
  assert.ok(Math.abs(origin(actual, "After") - origin(literal, "After")) <= 0.025, `${origin(actual, "After")} vs ${origin(literal, "After")}`);
});
it("reserves both brackets for a self-closing empty placeholder", async () => {
  const actual = await convert(document("", "Times New Roman", 18, true, true));
  const literal = await convert(document("<>", "Times New Roman", 18, false));
  // Visible portions round their origin to a twentieth of a point.
  assert.ok(Math.abs(origin(actual, "After") - origin(literal, "After")) <= 0.025, `${origin(actual, "After")} vs ${origin(literal, "After")}`);
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`preserves placeholder source and destination on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("empty"), previous = encode("previous PDF"), reason = new Error(failure);
  const scratch = new Set<unknown>();
  const filesystem = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort(reason);
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel publication" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal((await readFuseDirectory(backing, "/")).length, 2);
  } finally {await backing.destroy();}
});
