import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/odt-vertical-alignment/recorded.json" with {type: "json"};

const inputs = new Map(await Promise.all(recorded.cases.map(async entry => {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/odt-vertical-alignment/${entry.variant}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);
  return [entry.variant, bytes] as const;
})));
async function convert(variant: string | Uint8Array, route: "sync" | "async" | "file" | "command") {
  const input = typeof variant === "string" ? inputs.get(variant)! : variant, original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let bytes: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map<string, Uint8Array>([["/input.odt", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {stderr += new TextDecoder().decode(value);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height], [612, 792]);
  return {...page.evaluateDisplayList(), pageHeight: page.height};
}
function check(display: Awaited<ReturnType<typeof convert>>, entry: typeof recorded.cases[number]) {
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), entry.spans.map(span => span.text).join(""));
  let offset = 0;
  for (const span of entry.spans) {
    for (const glyph of display.glyphs.slice(offset, offset + span.text.length)) {
      assert.equal(glyph.fontSize, span.size);
      assert.ok(glyph.fontName.endsWith(span.font) || glyph.fontName === "Times-Roman", glyph.fontName);
      const baseline = span.origin[1]!;
      assert.ok(Math.abs(display.pageHeight - glyph.baselineY - baseline) < 0.001,
        `${entry.variant} ${span.text}: baseline ${display.pageHeight - glyph.baselineY}, expected ${baseline}`);
    }
    offset += span.text.length;
  }
}
for (const route of ["sync", "file"] as const)
it(`matches recorded ODT paragraph vertical-align and style resets (${route})`, async () => {
  const baseline = await convert("baseline", route);
  const uniform = await convert("uniform-plain", route);
  for (const entry of recorded.cases) {
    const display = await convert(entry.variant, route);
    check(display, entry);
    if (["plain", "auto", "inherited-reset"].includes(entry.variant) || entry.variant.endsWith("-removed")) assert.deepEqual(display, baseline);
    if (entry.variant === "uniform-top") assert.deepEqual(display, uniform);
    if (!["uniform-top", "uniform-plain"].includes(entry.variant)) {
      assert.deepEqual(display.glyphs.slice(17), baseline.glyphs.slice(17));
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.equal(glyph.matrix[4], baseline.glyphs[index]!.matrix[4]);
        assert.equal(glyph.advanceWidth, baseline.glyphs[index]!.advanceWidth);
      }
    }
  }
});
for (const route of ["async", "command"] as const)
it(`honors ODT top alignment through the ${route} wrapper`, async () => {
  check(await convert("top", route), recorded.cases.find(entry => entry.variant === "top")!);
});
for (const failure of ["output limit", "cancel publication"])
it(`keeps aligned ODT input, existing output and scratch ownership on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<Parameters<typeof backing.release>[1]>();
  const input = inputs.get("top")!, saved = new TextEncoder().encode("existing PDF"), reason = new Error("cancel aligned paragraph");
  let publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; if (failure === "cancel publication") controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.equal(publishing, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});

// These inheritance and reset variants reuse the recorded direct values.
for (const route of ["sync", "file"] as const)
it(`resolves default, named and automatic ODT paragraph styles (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const style = (name: string, value: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${value ? `style:vertical-align="${value}"` : ""}/></style:style>`;
  const input = (defaults: string, named = "", direct = "") => createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties style:vertical-align="${defaults}"/><style:text-properties fo:font-family="Times New Roman" fo:font-size="12pt"/></style:default-style>${style("Parent", named)}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Child", direct, "Parent")}<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="30pt"/></style:style></office:automatic-styles><office:body><office:text>${[0, 1].map(() => '<text:p text:style-name="Child">Small <text:span text:style-name="Large">LARGE</text:span> tail.<text:line-break/>Next</text:p>').join("")}</office:text></office:body></office:document-content>`)
  });
  const baseline = await convert(input("baseline"), route);
  assert.equal(baseline.glyphs.map(glyph => glyph.unicode).join(""), "Small LARGE tail.Next".repeat(2));
  for (const [alignment, rise] of [["top", 16.85], ["middle", 6.5], ["bottom", -3.9]] as const) {
    const display = await convert(input(alignment), route);
    for (const [index, glyph] of display.glyphs.entries()) {
      const withinParagraph = index % 21;
      const expectedRise = withinParagraph < 6 || withinParagraph >= 11 && withinParagraph < 17 ? rise : 0;
      assert.ok(Math.abs(glyph.baselineY - baseline.glyphs[index]!.baselineY - expectedRise) < 0.001, `${alignment} glyph ${index}: rise ${glyph.baselineY - baseline.glyphs[index]!.baselineY}, expected ${expectedRise}`);
      assert.equal(glyph.fontSize, baseline.glyphs[index]!.fontSize);
      assert.equal(glyph.matrix[4], baseline.glyphs[index]!.matrix[4]);
    }
  }
  const top = await convert(input("top"), route);
  assert.deepEqual(await convert(input("bottom", "top"), route), top);
  for (const reset of ["auto", "baseline"]) {
    assert.deepEqual(await convert(input("top", reset), route), baseline);
    assert.deepEqual(await convert(input("bottom", "top", reset), route), baseline);
  }
});

it("records controls that remove only paragraph vertical-align", () => {
  const decoder = new TextDecoder();
  for (const alignment of ["top", "middle", "bottom"]) {
    const original = readZipArchiveEntries(inputs.get(alignment)!);
    const removed = readZipArchiveEntries(inputs.get(`${alignment}-removed`)!);
    assert.deepEqual([...original.keys()].sort(), [...removed.keys()].sort());
    let changes = 0;
    for (const [name, bytes] of original) {
      if (Buffer.from(bytes).equals(removed.get(name)!)) continue;
      changes++;
      assert.equal(name, "content.xml");
      const before = parseXml(decoder.decode(bytes).replace(` style:vertical-align="${alignment}"`, ""));
      const after = parseXml(decoder.decode(removed.get(name)!));
      // The supplied XML serializer also omits the declaration and prolog newline.
      assert.deepEqual(before.children, after.children);
      assert.deepEqual(before.attributes, after.attributes);
    }
    assert.equal(changes, 1);
  }
});
