import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {DocxStoryContent, renderDocxStory} from "./docx-stories.js";
import reference from "./fixtures/docx-story-alphabetic/reference.json" with {type: "json"};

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
  it(`preserves recorded alphabetic story fields: ${sample.file} → ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-alphabetic/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      if (format === "pdf") checkPdf(output, sample.pages);
      else if (format === "odt") {
        const styles = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("styles.xml")));
        const fields = [...elements(styles)].filter(node => node.localName === "page-number");
        assert.equal(fields.length, 1);
        assert.equal(fields[0]!.attributes.find(attribute => attribute.localName === "num-format")?.value, sample.format === "alphabetic" ? "a" : "A");
        const files = new Map([["/input.odt", output]]);
        const reread = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
        assert.equal(reread.exitCode, 0, reread.stderr);
        checkPdf(files.get("/input.pdf")!, sample.pages);
      } else {
        const rtf = new TextDecoder().decode(output);
        assert.ok(rtf.includes(`{\\field{\\*\\fldinst PAGE \\\\* ${sample.format}}`), rtf);
        assert.ok(!rtf.includes("77"), "discard stale field cache");
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    } finally {await fs.destroy();}
  });

for (const route of ["sync", "async", "file"] as const) it(`renders alphabetic PAGE through the ${route} SDK`, async () => {
  const sample = reference.cases.find(sample => sample.file === "footer-page-ALPHABETIC-simple.docx")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-alphabetic/${sample.file}`, import.meta.url)));
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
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
    const files = new Map<string, Uint8Array>([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    checkPdf(files.get("/input.pdf")!, sample.pages);
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

for (const name of ["header-page-alphabetic-simple.docx", "footer-page-ALPHABETIC-simple.docx"])
  for (const format of ["odt", "rtf"] as const) it(`updates live ${format} fields after adding a fourth page: ${name}`, async () => {
    const sample = reference.cases.find(sample => sample.file === name)!;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-alphabetic/${name}`, import.meta.url)));
    const files = new Map<string, Uint8Array>([["/input.docx", input]]);
    const exported = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
    assert.equal(exported.exitCode, 0, exported.stderr);
    const output = files.get(`/input.${format}`)!;
    if (format === "odt") {
      const entries = readZipArchiveEntries(output);
      const content = new TextDecoder().decode(entries.get("content.xml"));
      entries.set("content.xml", new TextEncoder().encode(content.replace("</office:automatic-styles>", '<style:style style:name="AddedPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>')
        .replace("</office:text>", '<text:p text:style-name="AddedPage">Body page 4</text:p></office:text>')));
      files.set("/input.odt", createStoredZipArchive(Object.fromEntries(entries)));
    } else {
      const rtf = new TextDecoder().decode(output);
      // The reference reader loses section starts on its own RTF export. This
      // writer retains the standard restart controls, so our reread starts at 7.
      files.set("/input.rtf", new TextEncoder().encode(rtf.slice(0, rtf.lastIndexOf("}")) + "\\page\\pard Body page 4\\par}"));
    }
    const reread = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const last = sample.format === "alphabetic" ? "Header field: j" : "Footer field: J";
    checkPdf(files.get("/input.pdf")!, [...sample.pages, ["Body page 4", last]]);
    assert.deepEqual(files.get("/input.docx"), input);
  });

it("preserves PAGE switch order, Roman formats and unsupported instruction rejection", () => {
  for (const [instruction, expected] of [
    ["PAGE", "vii"], ["PAGE \\* roman", "vii"], ["PAGE \\* ROMAN", "VII"],
    ["PAGE \\* alphabetic", "g"], ["PAGE \\* ALPHABETIC", "G"],
    ["PAGE \\* alphabetic \\* MERGEFORMAT", "g"], ["PAGE \\* ALPHABETIC \\* MERGEFORMAT", "G"],
    ["PAGE \\* MERGEFORMAT \\* alphabetic", "vii"], ["PAGE \\* MERGEFORMAT \\* ALPHABETIC", "vii"]
  ]) {
    const story = new DocxStoryContent(400, 100);
    story.simple(instruction!);
    story.endLine();
    story.finish();
    const lines = renderDocxStory(story.parts, 400, 100, 7, 3, "lowerRoman");
    assert.equal(lines.flatMap(line => line.runs).map(run => "text" in run ? run.text : "").join(""), expected);
  }
  for (const instruction of ["PAGE \\* Alphabetic", "PAGE \\* alphabetic junk", "PAGE \\* ALPHABETIC \\* ROMAN", "PAGE \\* alphabetic".padEnd(257), "UNKNOWN"])
    assert.throws(() => new DocxStoryContent(400, 100).simple(instruction), {message: "Unsupported DOCX header/footer field instruction"});
});

for (const format of ["pdf", "odt", "rtf"]) for (const failure of ["output limit", "cancellation"])
  it(`keeps source and destination intact on alphabetic ${format} ${failure}`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-story-alphabetic/header-page-alphabetic-simple.docx", import.meta.url)));
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
    try {
      await writeFuseFile(fs, "/input.docx", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      if (failure === "cancellation") controller.abort();
      let diagnostic = "";
      const execution = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 200} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", format, "/input.docx"]),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
      });
      if (failure === "cancellation") await assert.rejects(async () => execution, {name: "AbortError"});
      else if (format === "rtf") {
        assert.equal((await execution).exitCode, 1);
        assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
      } else await assert.rejects(async () => execution, {name: "RangeError", message: "Output byte limit exceeded"});
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    } finally {await fs.destroy();}
  });
