import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const style = (id: string, properties = "", base = "") => `<w:style w:type="paragraph" w:styleId="${id}">${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
const base = style("PageStart", "<w:pageBreakBefore/>");
const selected = '<w:pStyle w:val="PageStart"/>';
function document(definitions: string, properties: string) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>First page</w:t></w:r></w:p><w:p><w:pPr>${properties}</w:pPr><w:r><w:t>Second page</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`)
  });
}
const cases: [string, string, string, number][] = [
  ["direct", "", "<w:pageBreakBefore/>", 2],
  ["paragraph style", base, selected, 2],
  ["inherited style", base + style("Child", "", "PageStart"), '<w:pStyle w:val="Child"/>', 2],
  ["multiple ancestors", base + style("Middle", "", "PageStart") + style("Child", "", "Middle"), '<w:pStyle w:val="Child"/>', 2],
  ["nearest style wins", base + style("Child", '<w:pageBreakBefore w:val="false"/>', "PageStart"), '<w:pStyle w:val="Child"/>', 1],
  ["direct true wins", style("PageStart", '<w:pageBreakBefore w:val="0"/>'), selected + "<w:pageBreakBefore/>", 2],
  ["unselected style", base, "", 1],
  ["default style", '<w:style w:type="paragraph" w:default="1" w:styleId="Default"><w:basedOn w:val="PageStart"/></w:style>' + base, "", 2],
  ["document defaults", '<w:docDefaults><w:pPrDefault><w:pPr><w:pageBreakBefore/></w:pPr></w:pPrDefault></w:docDefaults>', "", 2],
  ...["0", "false", "off"].map((value): [string, string, string, number] => ["direct " + value, base, selected + `<w:pageBreakBefore w:val="${value}"/>`, 1])
];
for (const mode of ["command", "async", "sync"] as const)
for (const [label, definitions, properties, pages] of cases)
it(`resolves page breaks from ${label} (${mode})`, async () => {
  const input = document(definitions, properties), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, pages);
  for (let index = 0; index < pages; index++) {
    const page = pdf.getPage(index), text = page.extractText();
    assert.equal(page.width, 792); assert.equal(page.height, 612);
    assert.equal(text.includes("First page"), pages === 1 || index === 0);
    assert.equal(text.includes("Second page"), pages === 1 || index === 1);
    if (pages === 1) assert.ok(text.indexOf("First page") < text.indexOf("Second page"));
  }
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
});

for (const failure of ["cycle", "output limit", "cancellation"])
it(`preserves source and destination on inherited page break ${failure}`, async () => {
  const input = document(base + style("Child", "", failure === "cycle" ? "Child" : "PageStart"), '<w:pStyle w:val="Child"/>');
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let stderr = "";
  const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  if (failure === "cycle") {
    assert.notEqual((await result).exitCode, 0);
    assert.ok(stderr.includes("style inheritance cycle"), stderr);
  } else await assert.rejects(async () => result, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});
