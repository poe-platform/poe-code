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
import reference from "./fixtures/docx-story-arabic/reference.json" with {type: "json"};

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
  it(`preserves recorded Arabic story fields: ${sample.file} → ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-arabic/${sample.file}`, import.meta.url)));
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
        assert.equal(fields[0]!.attributes.find(attribute => attribute.localName === "num-format")?.value, sample.format === "Arabic" ? "1" : undefined);
        const files = new Map([["/input.odt", output]]);
        const reread = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
        assert.equal(reread.exitCode, 0, reread.stderr);
        checkPdf(files.get("/input.pdf")!, sample.pages);
        if (sample.format === "Arabic" && sample.file.endsWith("simple.docx")) {
          const entries = readZipArchiveEntries(output);
          const content = new TextDecoder().decode(entries.get("content.xml"));
          const nodes = [...elements(parseXml(content))];
          const pageBreak = nodes.find(node => node.localName === "style" && node.children.some(child => child.localName === "paragraph-properties" && child.attributes.some(attribute => attribute.localName === "break-before" && attribute.value === "page")))!;
          const style = pageBreak.attributes.find(attribute => attribute.localName === "name")!.value;
          entries.set("content.xml", new TextEncoder().encode(content.replace("</office:text>", `<text:p text:style-name="${style}">Appended page</text:p></office:text>`)));
          files.set("/input.odt", createStoredZipArchive(Object.fromEntries(entries)));
          const appended = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
          assert.equal(appended.exitCode, 0, appended.stderr);
          checkPdf(files.get("/input.pdf")!, [...sample.pages, ["Appended page", `${sample.file.startsWith("header") ? "Header" : "Footer"} field: 10`]]);
        }
      } else {
        const rtf = new TextDecoder().decode(output);
        assert.ok(rtf.includes(`{\\field{\\*\\fldinst PAGE${sample.format === "Arabic" ? " \\\\* ARABIC" : ""}}`), rtf);
        assert.ok(!rtf.includes("77"), "discard stale field cache");
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    } finally {await fs.destroy();}
  });

for (const route of ["sync", "async", "file"] as const) it(`renders Arabic PAGE through the ${route} SDK`, async () => {
  const sample = reference.cases.find(sample => sample.file === "footer-page-Arabic-simple.docx")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-arabic/${sample.file}`, import.meta.url)));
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
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    checkPdf(files.get("/input.pdf")!, sample.pages);
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

it("preserves PAGE switch order, Roman formats and unsupported instruction rejection", () => {
  for (const [instruction, expected] of [
    ["PAGE", "vii"], ["PAGE \\* roman", "vii"], ["PAGE \\* ROMAN", "VII"],
    ["PAGE \\* arabic", "vii"], ["PAGE \\* ARABIC", "vii"], ["PAGE \\* Arabic", "7"],
    ["PAGE \\* arabic \\* MERGEFORMAT", "vii"], ["PAGE \\* Arabic \\* MERGEFORMAT", "7"],
    ["PAGE \\* MERGEFORMAT \\* arabic", "vii"], ["PAGE \\* MERGEFORMAT \\* Arabic", "vii"]
  ]) {
    const story = new DocxStoryContent(400, 100);
    story.simple(instruction!);
    story.endLine();
    story.finish();
    const lines = renderDocxStory(story.parts, 400, 100, 7, 3, "lowerRoman");
    assert.equal(lines.flatMap(line => line.runs).map(run => "text" in run ? run.text : "").join(""), expected);
  }
  for (const instruction of ["PAGE \\* Alphabetic", "PAGE \\* arabic junk", "PAGE \\* Arabic \\* ROMAN", "PAGE \\* arabic".padEnd(257), "UNKNOWN"])
    assert.throws(() => new DocxStoryContent(400, 100).simple(instruction), {message: "Unsupported DOCX header/footer field instruction"});
});

for (const format of ["pdf", "odt", "rtf"]) for (const failure of ["output limit", "cancellation"])
  it(`keeps source and destination intact on Arabic ${format} ${failure}`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-story-arabic/header-page-Arabic-simple.docx", import.meta.url)));
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
    const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancellation") controller.abort();
      return backing.publish!(...args);
    }};
    try {
      await writeFuseFile(fs, "/input.docx", input);
      await writeFuseFile(fs, `/input.${format}`, previous);

      let diagnostic = "";
      const execution = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 200} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", format, "/input.docx"]),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
      });
      if (failure === "cancellation") await assert.rejects(async () => execution, {name: "AbortError"});
      else if (format !== "rtf") await assert.rejects(async () => execution, {message: "Output byte limit exceeded"});
      else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", `input.${format}`].sort());
    } finally {await fs.destroy();}
  });
