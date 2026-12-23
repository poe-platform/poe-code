import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-numpages/reference.json" with {type: "json"};

const encoder = new TextEncoder(), decoder = new TextDecoder();
function fixture(name: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-numpages/${name}`, import.meta.url)));
}
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function checkPdf(output: Uint8Array, expected: string[][]) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, expected.length);
  for (const [index, lines] of expected.entries())
    assert.deepEqual(pdf.getPage(index).extractText().trim().split("\n").filter(Boolean).sort(), [...lines].sort());
}

for (const sample of reference.cases) for (const format of ["pdf", "odt", "rtf"] as const)
  it(`preserves recorded story NUMPAGES: ${sample.file} → ${format}`, async () => {
    const input = fixture(sample.file);
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += decoder.decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "pdf") checkPdf(output, sample.pages);
      else if (format === "odt") {
        const styles = parseXml(decoder.decode(readZipArchiveEntries(output).get("styles.xml")));
        const fields = [...elements(styles)].filter(node => node.localName === "page-count");
        assert.equal(fields.length, 1);
        assert.equal(fields[0]!.attributes.find(attribute => attribute.localName === "num-format")?.value ?? null, sample.odtFormat);
      } else {
        const formats: Record<string, string> = {i: "roman", I: "ROMAN", a: "alphabetic", A: "ALPHABETIC", "1": "ARABIC"};
        const instruction = `NUMPAGES${sample.odtFormat ? ` \\\\* ${formats[sample.odtFormat]}` : ""}`;
        assert.ok(decoder.decode(output).includes(`{\\field{\\*\\fldinst ${instruction}}`), decoder.decode(output));
      }
      if (format !== "pdf") assert.ok(!decoder.decode(output).includes(">77<") && !decoder.decode(output).includes("\\fldrslt 77"));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decoder.decode(entry.name)), [`input.${format}`]);
    } finally {await fs.destroy();}
  });

for (const route of ["sync", "async", "file"] as const) it(`renders formatted NUMPAGES through the ${route} SDK`, async () => {
  const sample = reference.cases.find(sample => sample.file === "header-numpages-ROMAN-simple.docx")!;
  const input = fixture(sample.file), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  if (route === "file") {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      checkPdf(await readFuseFile(fs, "/input.pdf"), sample.pages);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally {await fs.destroy();}
  } else {
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    checkPdf(files.get("/input.pdf")!, sample.pages);
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

for (const [name, next] of [["header-numpages-ROMAN-simple.docx", "IV"], ["footer-numpages-alphabetic-simple.docx", "d"]] as const)
  for (const format of ["odt", "rtf"] as const) it(`recalculates live ${format} totals after appending a page: ${name}`, async () => {
    const sample = reference.cases.find(sample => sample.file === name)!;
    const files = new Map<string, Uint8Array>([["/input.docx", fixture(name)]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get(`/input.${format}`)!;
    for (const append of [false, true]) {
      let input: Uint8Array = output;
      if (append && format === "rtf") {
        const rtf = decoder.decode(output);
        input = encoder.encode(rtf.slice(0, rtf.lastIndexOf("}")) + "\\page Body page 4\\par}");
      } else if (append) {
        const entries = Object.fromEntries(readZipArchiveEntries(output));
        const content = decoder.decode(entries["content.xml"]);
        // Add only a paragraph with an existing page-break style; leave fields and caches untouched.
        const root = parseXml(content);
        const style = [...elements(root)].find(node => node.localName === "style" && node.children.some(child => child.attributes.some(attribute => attribute.localName === "break-before" && attribute.value === "page")))!;
        const styleName = style.attributes.find(attribute => attribute.localName === "name")!.value;
        entries["content.xml"] = encoder.encode(content.replace("</office:text>", `<text:p text:style-name="${styleName}">Body page 4</text:p></office:text>`));
        input = createStoredZipArchive(entries);
      }
      files.set(`/input.${format}`, input);
      const reread = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
      assert.equal(reread.exitCode, 0, reread.stderr);
      const expected = append ? Array.from({length: 4}, (_, i) => [`${name.startsWith("header") ? "Header" : "Footer"} field: ${next}`, `Body page ${i + 1}`]) : sample.pages;
      checkPdf(files.get("/input.pdf")!, expected);
      assert.deepEqual(files.get(`/input.${format}`), input);
    }
  });

for (const format of ["pdf", "odt", "rtf"]) for (const mode of ["cancel", "budget"] as const)
  it(`preserves formatted story input and previous ${format} output on ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
    const input = fixture("footer-numpages-alphabetic-simple.docx"), previous = encoder.encode("saved");
    try {
      await writeFuseFile(fs, "/input.docx", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      const filesystem = new Proxy(fs, {get(target, key) {
        if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
          const chunks = (async function* () {
            for await (const bytes of args[2]) {controller.abort(failure); yield bytes;}
          })();
          return target.publish!(args[0], args[1], chunks, args[3]);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }});
      let diagnostic = "";
      const conversion = runSofficeFileCli(["--convert-to", format, "/input.docx"], {
        filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decoder.decode(bytes);}}
      });
      if (mode === "budget" && format === "rtf") {
        assert.equal((await conversion).exitCode, 1);
        assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
      } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    } finally {await fs.destroy();}
  });
