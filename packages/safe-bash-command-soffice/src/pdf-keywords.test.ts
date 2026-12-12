import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const meta = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const core = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";

function document(format: string, keywords: string | undefined) {
  const metadata = format === "odt"
    ? `<o:document-meta xmlns:o="${office}" xmlns:m="${meta}" xmlns:dc="http://purl.org/dc/elements/1.1/"><o:meta><dc:title>Not keywords</dc:title><m:user-defined>Not keywords</m:user-defined><wrong:keyword xmlns:wrong="urn:other">Not keywords</wrong:keyword>${keywords === undefined ? "" : `<m:keyword>${keywords}</m:keyword>`}</o:meta></o:document-meta>`
    : `<c:coreProperties xmlns:c="${core}" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Not keywords</dc:title><dc:subject>Not keywords</dc:subject><wrong:keywords xmlns:wrong="urn:other">Not keywords</wrong:keywords>${keywords === undefined ? "" : `<c:keywords>${keywords}</c:keywords>`}</c:coreProperties>`;
  return createStoredZipArchive(format === "odt" ? {
    "content.xml": encode('<office><text:p>Unchanged body</text:p></office>'), "meta.xml": encode(metadata)
  } : {
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Unchanged body</w:t></w:r></w:p></w:body></w:document>'), "docProps/core.xml": encode(metadata)
  });
}

async function convert(input: Uint8Array, format: string, route: "command" | "file", filter = "pdf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${format}`, input);
    const args = ["--headless", "--convert-to", filter, `/input.${format}`];
    let diagnostic = "", largest = 0;
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        const chunks = (async function* () {for await (const bytes of args[2]) {largest = Math.max(largest, bytes.length); yield bytes;}})();
        return target.publish!(args[0], args[1], chunks, args[3]);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.pdf"].sort());
    assert.ok(largest > 0 && largest <= 16384);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const format of ["odt", "docx"]) for (const route of ["command", "file"] as const) {
  it(`preserves supplied ${format} keywords without changing body layout (${route})`, async () => {
    const plain = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pdf-keywords/${format}-metadata-plain.${format}`, import.meta.url))), format, route);
    const authored = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pdf-keywords/${format}-metadata-keywords.${format}`, import.meta.url))), format, route);
    assert.equal(plain.getMetadata().keywords ?? "", "");
    assert.equal(authored.getMetadata().keywords, "planning, review");
    assert.deepEqual(authored.getMetadata(), {...plain.getMetadata(), keywords: "planning, review"});
    assert.equal(authored.pageCount, plain.pageCount);
    assert.equal(authored.extractText(), plain.extractText());
    for (let page = 0; page < plain.pageCount; page++) assert.deepEqual(authored.getPage(page).evaluateDisplayList(), plain.getPage(page).evaluateDisplayList());
  });

  it(`decodes ${format} Unicode and XML keywords once and keeps other properties out (${route})`, async () => {
    const plain = await convert(document(format, undefined), format, route);
    assert.equal(plain.getMetadata().keywords ?? "", "");
    for (const [xml, expected] of [["", ""], ['café, 日本語 &#x1F680; &amp; &lt;review&gt; &quot;yes&quot; &apos;ok&apos; &amp;#65; <![CDATA[<literal>&amp;]]>', 'café, 日本語 🚀 & <review> "yes" \'ok\' &#65; <literal>&amp;']]) {
      const pdf = await convert(document(format, xml), format, route);
      assert.equal(pdf.getMetadata().keywords ?? "", format === "docx" && xml ? 'café, 日本語, 🚀, &, <review>, "yes", \'ok\', &#65, <literal>&amp, ' : expected);
      assert.deepEqual(pdf.getPage(0).evaluateDisplayList(), plain.getPage(0).evaluateDisplayList());
    }
  });
}

for (const format of ["odt", "docx"]) it(`streams long ${format} keywords across UTF-8 and PDF string boundaries`, async () => {
  const value = "café日本語🚀&<> ;:\t".repeat(2000);
  const pdf = await convert(document(format, `<![CDATA[${value}]]>`), format, "command");
  assert.equal(pdf.getMetadata().keywords, format === "docx" ? "café日本語🚀&<>, ".repeat(2000) : value);
});

for (const format of ["odt", "docx"]) it(`keeps ${format} PDF/A keywords consistent with XMP`, async () => {
  const pdf = await convert(document(format, "résumé &amp; review"), format, "file", 'pdf:writer_pdf_Export:{"SelectPdfVersion":1}');
  const expected = format === "docx" ? "résumé, &amp;, review" : "résumé &amp; review";
  assert.equal(pdf.getMetadata().keywords, format === "docx" ? "résumé, &, review" : "résumé & review");
  const catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
  const xmp = pdf.cos.resolve(dictGet(catalog, "Metadata"));
  assert.equal(xmp?.kind, "stream");
  if (xmp?.kind === "stream") assert.ok(new TextDecoder().decode(xmp.rawBytes).includes(`<pdf:Keywords>${expected}</pdf:Keywords>`));
});

for (const format of ["odt", "docx"]) for (const failure of ["input", "output", "cancel"] as const) it(`keeps ${format} keywords source and destination intact on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(format, "planning, review"), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, `/input.${format}`, input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel document keywords conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", `/input.${format}`]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.pdf"].sort());
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"]) it(`imports ${format} keyword delimiters with format-specific semantics`, async () => {
  for (const delimiter of [" ", ",", ";", ":", "\t", "\n", "\u00a0"]) {
    const value = `alpha${delimiter}beta`;
    const pdf = await convert(document(format, value), format, "command");
    assert.equal(pdf.getMetadata().keywords, format === "docx" && delimiter !== "\n" && delimiter !== "\u00a0" ? "alpha, beta" : value);
  }
  for (const [value, expected] of [["alpha" + " ;:\t".repeat(5000) + "beta", "alpha, beta"], ["alpha ;,:\tbeta", "alpha, beta"], [" \talpha;beta: ", ", alpha, beta, "], [" ;:\t,", ", "], ["alpha&#32;<![CDATA[;]]>&#9;beta", "alpha, beta"]]) {
    if (format !== "docx") continue;
    const pdf = await convert(document(format, value), format, "file");
    assert.equal(pdf.getMetadata().keywords, expected);
  }
});
