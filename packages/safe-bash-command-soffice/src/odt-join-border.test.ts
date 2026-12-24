import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {gunzipSync} from "node:zlib";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports. These fixtures
// isolate border topology and layout deltas, not unrelated font/device rounding.
const samples: {name: string; entries: Record<string, string>; paths?: number[]; horizontal?: number[]}[] = JSON.parse(gunzipSync(await readFile(new URL("./fixtures/odt-join-border.json.gz", import.meta.url))).toString());
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList());
  } finally {await fs.destroy();}
}
for (const sample of samples) test(`ODT join-border matches recorded WASM ${sample.name}`, async () => {
  const pages = await convert(createStoredZipArchive(Object.fromEntries(Object.entries(sample.entries).map(([name, value]) => [name, new TextEncoder().encode(value)]))));
  if (sample.paths) assert.deepEqual(pages.map(page => page.paths.length), sample.paths);
  if (sample.horizontal) assert.deepEqual(pages.map(page => page.paths.filter(path => {
    const [a, b] = path.segments;
    return a?.kind === "move" && b?.kind === "line" && a.y === b.y;
  }).length), sample.horizontal);
  const text = pages.flatMap(page => page.glyphs.map(glyph => glyph.unicode)).join("");
  assert.ok(text.includes("Alpha") || sample.name.startsWith("many-paragraphs"));
  assert.ok(text.includes("Before") && text.includes("After"));
  if (sample.name === "vertical-gap-true") {
    const sides = pages[0]!.paths.flatMap(path => {
      const [a, b] = path.segments;
      return a?.kind === "move" && b?.kind === "line" && a.x === b.x ? [{x: a.x, top: a.y, bottom: b.y}] : [];
    });
    for (const x of new Set(sides.map(side => side.x))) {
      const pair = sides.filter(side => side.x === x);
      assert.equal(pair.length, 2);
      assert.equal(pair[0]!.bottom, pair[1]!.top);
    }
  }
});
test("ODT joining removes both interior border clearances from layout", async () => {
  const baselines = [];
  for (const flag of ["true", "false"]) {
    const sample = samples.find(sample => sample.name === `same-two-${flag}`)!;
    const [page] = await convert(createStoredZipArchive(Object.fromEntries(Object.entries(sample.entries).map(([name, value]) => [name, new TextEncoder().encode(value)]))));
    baselines.push([...new Set(page!.glyphs.map(glyph => glyph.baselineY))]);
  }
  const joined = baselines[0]!, separate = baselines[1]!;
  assert.ok(Math.abs(joined[1]! - joined[2]! - 14) < 0.01);
  assert.ok(Math.abs((separate[1]! - separate[2]!) - (joined[1]! - joined[2]!) - 6.8) < 0.01);
});

for (const defaultJoin of [undefined, false]) test(`ODT join-border resolves defaults (${defaultJoin}), inheritance and cached overrides per boundary`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const content = `<office:document-content ${ns}><office:body><office:text>${["", "", "On", "Off", "Child", "Child", "Off", "On", ""].map((name, i) => `<text:p${name ? ` text:style-name="${name}"` : ""}>${i}</text:p>`).join("")}</office:text></office:body></office:document-content>`;
  const styles = `<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:border="2pt solid #cc0000" fo:padding="1.4pt" fo:line-height="14pt" fo:margin-top="0pt" fo:margin-bottom="0pt"${defaultJoin === false ? ' style:join-border="false"' : ""}/><style:text-properties fo:font-size="12pt" fo:font-family="Courier New"/></style:default-style><style:style style:name="On" style:family="paragraph"><style:paragraph-properties style:join-border="1"/></style:style><style:style style:name="Off" style:family="paragraph" style:parent-style-name="On"><style:paragraph-properties style:join-border="0"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="On"/></office:styles></office:document-styles>`;
  const [page] = await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(content), "styles.xml": new TextEncoder().encode(styles)}));
  assert.equal(page!.glyphs.map(glyph => glyph.unicode).join(""), "012345678");
  assert.equal(page!.paths.length, defaultJoin === false ? 28 : 24);
  const joined = [defaultJoin !== false, defaultJoin !== false, true, false, true, true, false, true];
  for (const [i, join] of joined.entries()) {
    const distance = page!.glyphs[i]!.baselineY - page!.glyphs[i + 1]!.baselineY;
    assert.ok(Math.abs(distance - (join ? 14 : 20.8)) < 0.01, `boundary ${i}: ${distance}`);
  }
});

for (const failure of ["output", "cancel"] as const) test(`ODT joined borders preserve files and release handles on ${failure}`, async () => {
  const sample = samples.find(sample => sample.name === "same-three-true")!;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries(sample.entries).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous PDF");
  const handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem, signal: controller.signal, limits: failure === "output" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}
    }), failure === "cancel" ? {name: "AbortError"} : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
