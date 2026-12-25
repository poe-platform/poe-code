import assert from "node:assert/strict";
import { it } from "node:test";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixtures = [
  "<office xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" xmlns:table=\"urn:oasis:names:tc:opendocument:xmlns:table:1.0\"><text:p>\ufeff visible </text:p></office>",
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>&#xfeff;visible</text:p></office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:h> Title </text:h><text:p> a <text:span>b</text:span> c </text:p><text:p> </text:p></office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>&#x26;#65; &amp;lt; &#32; &lt;&gt;&quot;&apos;</text:p><text:p>\r\n x\r y\n </text:p></office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>before</text:p><table:table><table:table-row><table:table-cell><text:p>A</text:p><text:p>B</text:p></table:table-cell><table:table-cell> </table:table-cell></table:table-row><table:table-row/><table:table-row><table:table-cell><text:p>C</text:p></table:table-cell></table:table-row></table:table><text:p>after</text:p></office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"> fallback <x>raw &amp; text</x> </office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p/><!-- skipped --><text:p> </text:p></office>',
  '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p> &#x000000000000000000000000000000000000000000041; &bogus; &#xZ; </text:p></office>'
];
for (const extension of ["odt", "ods", "odp"]) for (const [index, xml] of fixtures.entries()) {
  it(`extracts retained ${extension} text with byte-SDK parity (${index})`, async () => {
    const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
    const bytes = createStoredZipArchive({ "content.xml": encode(xml) });
    await writeFuseFile(fs, path, bytes);
    const expected = await runSofficeCli(["--cat", path], new Map([[path, bytes]]));
    const filesystem = fs;
    let stdout = "", stderr = "";
    const actual = await runSofficeFileCli(["--cat", path], { filesystem:filesystem,
      stdout: { async write(bytes) { stdout += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes); } } });
    if (index === 7) {
      assert.deepEqual(expected, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML: undeclared entity\n"});
      assert.deepEqual({...actual, stdout, stderr}, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML lexical structure.\n"});
    } else assert.deepEqual({ ...actual, stdout, stderr }, expected);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [path.slice(1)]);
  });
}

it("spills long OpenDocument paragraphs and block metadata while respecting sink backpressure", async () => {
  const fs = createMemoryFuseFileSystem(), text = "a".repeat(3000000) + " &amp; &#x" + "0".repeat(20000) + "41;";
  const xml = `<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>${text}</text:p>${"<text:p>x</text:p>".repeat(5000)}</office>`;
  const bytes = createStoredZipArchive({ "content.xml": encode(xml) });
  await writeFuseFile(fs, "/input.odt", bytes);
  const expected = await runSofficeCli(["--cat", "/input.odt"], new Map([["/input.odt", bytes]]));
  const scratch=new Set<unknown>();let stdout = "", busy = false, opened = 0, closed = 0;
  const filesystem = new Proxy(fs, {get(target,key){if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);opened++;scratch.add(entry.fh);return entry;};
if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.delete(args[1]))closed++;return target.release(...args);};if(key==="read")return async(...args:Parameters<typeof target.read>)=>{assert.ok(args[3]<=16384);return target.read(...args);};
 if(key==="write")return async(...args:Parameters<NonNullable<typeof target.write>>)=>{assert.ok(args[3].length<=16384);return target.write!(...args);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const result = await runSofficeFileCli(["--cat", "/input.odt"], { filesystem:filesystem,
    stdout: { async write(bytes) {
      assert.equal(busy, false); busy = true;
      assert.ok(bytes.length <= 16384);
      await Promise.resolve(); stdout += new TextDecoder().decode(bytes); busy = false;
    } }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
  assert.equal(result.exitCode, 0); assert.equal(stdout, expected.stdout);
  assert.ok(opened > 0); assert.equal(closed, opened);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.odt"]);
});

for (const mode of ["output-limit", "cancel", "sink", "malformed"] as const) it(`retires OpenDocument backing on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  await writeFuseFile(fs, "/input.odt", mode === "malformed" ? Uint8Array.of(1, 2, 3) : createStoredZipArchive({ "content.xml": encode('<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>' + "a".repeat(1100000) + '</text:p></office>') }));
  let writes = 0, diagnostic = "";
  const operation = runSofficeFileCli(["--cat", "/input.odt"], { filesystem:fs,
    signal: controller.signal, limits: mode === "output-limit" ? { maxOutputBytes: 100 } : {},
    inputBudget: { check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); } },
    stdout: { async write() { writes++; if (mode === "sink") throw failure; } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } } });
  if (mode === "malformed") { assert.equal((await operation).exitCode, 1); assert.match(diagnostic, /conversion failed/); }
  else await assert.rejects(operation, error => mode === "output-limit" ? error instanceof RangeError : error === failure);
  if (mode !== "sink") assert.equal(writes, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.odt"]);
});

// ODS HTML uses the spreadsheet reader and is covered by ods-html.test.ts.
for (const extension of ["odt", "ods", "odp"]) for (const format of extension === "ods" ? ["txt", "md", "docx"] : ["txt", "md", "html", "docx"]) it(`retains ${extension} to ${format} conversion with table and paragraph spacing`, async () => {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
  const xml = '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:h>Title</text:h><text:p>Body &amp; text</text:p><table:table><table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell><text:p>B</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>C</text:p></table:table-cell></table:table-row></table:table><text:p>End</text:p></office>';
  const bytes = createStoredZipArchive({ "content.xml": encode(xml) }), files = new Map([[path, bytes]]);
  await writeFuseFile(fs, path, bytes);
  const args = ["--convert-to", format, path], expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const actual = await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...actual, stdout, stderr }, expected);
  const output = await readFuseFile(fs, `/input.${format}`), expectedOutput = files.get(`/input.${format}`)!;
  if (format === "docx") {
    // All retained OpenDocument inputs use Writer heading defaults. Use the
    // Writer byte exporter as the reference; legacy ODS/ODP omit that formatting.
    const writerFiles = new Map([["/input.odt", bytes]]);
    await runSofficeCli(["--convert-to", "docx", "/input.odt"], writerFiles);
    const actualParts = readZipArchiveEntries(output), expectedParts = readZipArchiveEntries(writerFiles.get("/input.docx")!);
    // Explicit default alignment and zero spacing have the same meaning as omitted properties in
    // these minimal documents, which contain no paragraph-style defaults.
    const document = (element: XmlElement): unknown => {
      if (element.localName === "jc" && element.attributes.length === 1 && element.attributes[0]?.value === "left") return undefined;
      if (element.localName === "spacing" && element.attributes.length === 2 && element.attributes.every(attribute => ["before", "after"].includes(attribute.localName) && attribute.value === "0")) return undefined;
      // The byte SDK's legacy Heading1 reference is replaced by a direct outline rank.
      if (element.localName === "pStyle" && element.attributes[0]?.value === "Heading1") return {name: "w:outlineLvl", namespace: element.namespace, attributes: element.attributes.map(attribute => ({...attribute, value: "0"})), text: element.text, children: []};
      const children = element.children.map(document).filter(child => child !== undefined);
      if (element.localName === "pPr" && !children.length && !element.attributes.length && !element.text) return undefined;
      return {name: element.name, namespace: element.namespace, attributes: element.attributes, text: element.text, children};
    };
    assert.deepEqual(document(parseXml(new TextDecoder().decode(actualParts.get("word/document.xml")))),
      document(parseXml(new TextDecoder().decode(expectedParts.get("word/document.xml")))));
    actualParts.delete("word/document.xml"); expectedParts.delete("word/document.xml");
    assert.deepEqual(actualParts, expectedParts);
  } else if (format === "txt") assert.equal(new TextDecoder().decode(output), "Title\nBody & text\nA\tB\nC\nEnd\n");
  else assert.deepEqual(output, expectedOutput);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, `input.${format}`].sort());
});

// Independent ZIP/DEFLATE vector generated with Python's zipfile, not the package codec.
it("extracts a compressed OpenDocument member across many decoder chunks", async () => {
  const bytes = Uint8Array.from(atob("UEsDBBQAAAAIAAAAIQBDSDjbqgAAAGKcAAALAAAAY29udGVudC54bWztyDEKgzAUANCrBARXaSkOGgLtTYrkg0MxQ4Yc34P0vfHlK+I8asm9jr618k7z99f29EnzNB6xvp57cs4555xzzjnnnHPOOeecc84555xzzjnnnHPOOeecc84555xzzjnnnHPOOeecc84555xzzjnnnHPOOeecc84555xzzjnnnHPOOeecc84555xzzjnnnHPOOeecc84555xz7l8vL72OvrWSlyviPGq5AVBLAQIUAxQAAAAIAAAAIQBDSDjbqgAAAGKcAAALAAAAAAAAAAAAAACAAQAAAABjb250ZW50LnhtbFBLBQYAAAAAAQABADkAAADTAAAAAAA="), value => value.charCodeAt(0));
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.odt", bytes);
  const decoder = new TextDecoder(); let output = "";
  const result = await runSofficeFileCli(["--cat", "/input.odt"], { filesystem:fs,
    stdout: { async write(bytes) { output += decoder.decode(bytes, { stream: true }); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
  output += decoder.decode();
  assert.equal(result.exitCode, 0); assert.equal(output, "A & B 🙂 ".repeat(2000).trimEnd() + "\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input.odt"]);
});

for (const inputs of [["/bad.odt", "/missing"], ["/missing", "/bad.odt"]]) it(`preserves operand error order: ${inputs.join(", ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = createStoredZipArchive({ "content.xml": encode('<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:p>&#x110000;</text:p></office>') });
  await writeFuseFile(fs, "/bad.odt", bytes);
  const expected = await runSofficeCli(["--cat", ...inputs], new Map([["/bad.odt", bytes]]));
  let stdout = "", stderr = "";
  const actual = await runSofficeFileCli(["--cat", ...inputs], { filesystem:fs,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  if (inputs[0] === "/bad.odt") {
    assert.deepEqual(expected, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML: invalid character reference\n"});
    assert.deepEqual({...actual, stdout, stderr}, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML lexical structure.\n"});
  } else assert.deepEqual({ ...actual, stdout, stderr }, expected);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["bad.odt"]);
});

for (const format of ["html", "docx"]) for (const [index, xml] of [...fixtures, "", undefined].entries()) it(`retains ${format} escaping, title and empty-document behavior (${index})`, async () => {
  const fs = createMemoryFuseFileSystem(), path = "/input<&.odt", output = `/input<&.${format}`;
  const bytes = createStoredZipArchive(xml === undefined ? {} : { "content.xml": encode(xml) });
  await writeFuseFile(fs, path, bytes);
  const files = new Map([[path, bytes]]), args = ["--convert-to", format, path];
  const expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const actual = await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  if (index === 7 && format === "html") {
    assert.deepEqual(expected, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML: undeclared entity\n"});
    assert.deepEqual({...actual, stdout, stderr}, {exitCode: 1, stdout: "", stderr: "Error: conversion failed: Invalid XML lexical structure.\n"});
  } else assert.deepEqual({ ...actual, stdout, stderr }, expected);
  if (expected.exitCode !== 0) {
    assert.equal(files.has(output), false);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [path.slice(1)]);
    return;
  }
  assert.deepEqual(format === "docx" ? readZipArchiveEntries(await readFuseFile(fs, output)) : await readFuseFile(fs, output),
    format === "docx" ? readZipArchiveEntries(files.get(output)!) : files.get(output));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input<&.${format}`, "input<&.odt"].sort());
});

for (const format of ["html", "docx"]) it(`keeps large escaped ${format} and table metadata contiguous while caller caches spill`, async () => {
  const fs = createMemoryFuseFileSystem();
  const paragraph = "a".repeat(1100000) + '🙂 < & " '.repeat(500);
  const xml = '<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><text:h>Heading</text:h><text:p>' + paragraph.replaceAll("&", "&amp;").replaceAll("<", "&lt;") + '</text:p><table:table>' + '<table:table-row><table:table-cell><text:p>A B</text:p></table:table-cell><table:table-cell><text:p>C</text:p></table:table-cell></table:table-row>'.repeat(1500) + '</table:table><text:p>End</text:p></office>';
  const bytes = createStoredZipArchive({ "content.xml": encode(xml) }), files = new Map([["/input.odt", bytes]]);
  await writeFuseFile(fs, "/input.odt", bytes);
  const args = ["--convert-to", format, "/input.odt"], expected = await runSofficeCli(args, files);
  let largest = 0;
  const filesystem = new Proxy(fs, {get(target,key){if(key==="publish")return async(parent:Parameters<NonNullable<typeof target.publish>>[0],name:Uint8Array,chunks:AsyncIterable<Uint8Array>,options:Parameters<NonNullable<typeof target.publish>>[3])=>{
 const source=(async function*(){for await(const bytes of chunks){largest=Math.max(largest,bytes.length);yield bytes;}})();return target.publish!(parent,name,source,options);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const actual = await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
  assert.equal(actual.exitCode, expected.exitCode);
  const output = await readFuseFile(fs, `/input.${format}`), expectedOutput = files.get(`/input.${format}`)!;
  assert.deepEqual(format === "docx" ? readZipArchiveEntries(output) : output, format === "docx" ? readZipArchiveEntries(expectedOutput) : expectedOutput);
  assert.ok(largest > 0 && largest <= 16384);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.odt"].sort());
});
