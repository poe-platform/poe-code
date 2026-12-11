import path from "node:path";
import {createContext, runInContext} from "node:vm";
import {build} from "esbuild";
import ts from "typescript";
import {expect, it, onTestFinished} from "vitest";
import {manifest, packageRoot, publishedOptions} from "./safe-bash-published.fixture.js";
import {wasmVmFixture} from "./wasm-vm.fixture.js";

it("accepts canonical public filesystem types through the published soffice API", () => {
  expect(Object.keys(manifest.dependencies)).not.toContain("@poe-code/safe-fs");
  const filename = path.join(packageRoot, "script-storage-consumer.mts");
  const source = 'import {runSofficeFileCli} from "@poe-platform/safe-bash/commands/soffice"; import type {FuseFileSystem} from "@poe-platform/safe-fs/contracts"; import {createEngine} from "@poe-platform/safe-bash/commands/ssconvert/core"; createEngine().transcode({input: {kind: "stream", source: []}, destination: {kind: "stream", sink: {async write(bytes: Uint8Array) {}}}, exportType: "csv"}, {signal: new AbortController().signal}); declare const filesystem: FuseFileSystem; runSofficeFileCli(["--cat", "/input.txt"], {filesystem, stdout: {async write(bytes: Uint8Array) {}}, stderr: {async write(bytes: Uint8Array) {}}});';
  const compilerOptions: ts.CompilerOptions = {strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, customConditions: ["workerd"]};
  const host = ts.createCompilerHost(compilerOptions);
  const read = host.readFile, exists = host.fileExists;
  host.readFile = file => file === filename ? source : read(file);
  host.fileExists = file => file === filename || exists(file);
  const program = ts.createProgram([filename], compilerOptions, host);
  expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([]);
  expect(program.getSourceFiles().some(file => file.fileName.includes("/packages/") && !file.fileName.includes("/node_modules/") && file.fileName.includes("/src/"))).toBe(false);
});

it("runs retained Soffice conversions from the portable package without host capabilities", async () => {
  const wasm = wasmVmFixture();
  const options = publishedOptions("workerd");
  const result = await build({...options, format: "cjs", plugins: [...options.plugins!, wasm.plugin],
    stdin: {resolveDir: packageRoot, contents: 'export {runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "@poe-platform/safe-bash/commands/soffice"; export {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-platform/safe-fs/core";'}});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).some(file => file.startsWith("node:") || file.includes("/packages/") && !file.includes("/node_modules/") && file.includes("/src/"))).toBe(false);
  const module = {exports: {} as {createStoredZipArchive: typeof import("@poe-platform/safe-bash/commands/soffice").createStoredZipArchive; runSofficeFileCli: typeof import("@poe-platform/safe-bash/commands/soffice").runSofficeFileCli; readZipArchiveEntries: typeof import("@poe-platform/safe-bash/commands/soffice").readZipArchiveEntries} & Pick<typeof import("@poe-platform/safe-fs/core"), "createMemoryFuseFileSystem" | "readFuseFile" | "writeFuseFile" | "readFuseDirectory">};
  runInContext("(function(module, exports) {\n" + result.outputFiles[0]!.text + "\n})(module, module.exports);", createContext({module, exports: module.exports, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, AbortSignal, AbortController, structuredClone, ReadableStream, WritableStream, TransformStream, queueMicrotask, setTimeout, clearTimeout, crypto: globalThis.crypto, atob, btoa, wasmModules: wasm.wasmModules}));
  const {runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} = module.exports;
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.md", new TextEncoder().encode("# Packed document\nCaller-backed text"));
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => {throw new Error("whole-file fallback forbidden");};
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  for (const format of ["html", "docx", "pdf"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/input.md"], {filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    const text = new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes);
    expect(text).toContain(format === "pdf" ? "%PDF-1.7" : "Packed document");
  }
  await writeFuseFile(fs, "/office.odt", createStoredZipArchive({"content.xml": new TextEncoder().encode("<office><text:p>Packed &amp; retained</text:p></office>")}));
  let output = "";
  const extracted = await runSofficeFileCli(["--cat", "/office.odt"], {filesystem,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(extracted.exitCode).toBe(0); expect(output).toBe("Packed & retained\n");
  const converted = await runSofficeFileCli(["--convert-to", "html", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(converted.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/office.html"))).toContain("<p>Packed &amp; retained</p>");
  const docx = await runSofficeFileCli(["--convert-to", "docx", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docx.exitCode).toBe(0);
  expect(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/office.docx")).get("word/document.xml"))).toContain("<w:t>Packed &amp; retained</w:t>");
  const pdf = await runSofficeFileCli(["--convert-to", "pdf", "/office.odt"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(pdf.exitCode).toBe(0);
  expect(new TextDecoder().decode((await readFuseFile(fs, "/office.pdf")).subarray(0, 8))).toBe("%PDF-1.7");
  await writeFuseFile(fs, "/book.xlsx", createStoredZipArchive({
    "[Content_Types].xml": new TextEncoder().encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    "_rels/.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": new TextEncoder().encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'),
    "xl/sharedStrings.xml": new TextEncoder().encode('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Packed spreadsheet</t></si></sst>')
  }));
  let sheetText = "";
  const sheet = await runSofficeFileCli(["--cat", "/book.xlsx"], {filesystem,
    stdout: {async write(bytes) {sheetText += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(sheet.exitCode).toBe(0); expect(sheetText).toBe("Packed spreadsheet\n");
  const sheetConversion = await runSofficeFileCli(["--convert-to", "txt", "/book.xlsx"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(sheetConversion.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/book.txt"))).toBe("Packed spreadsheet\n");
  for (const input of ["/book.xlsx", "/book.csv"]) for (const format of ["html", "docx", "pdf", "csv", "xlsx"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, input], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/book." + format);
    const text = new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : format === "xlsx" ? readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml") : bytes);
    expect(text).toContain(format === "pdf" ? "%PDF-1.7" : "Packed spreadsheet");
  }
  for (const format of ["csv", "xlsx"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, "/input.md"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    expect(new TextDecoder().decode(format === "xlsx" ? readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml") : bytes)).toContain("Packed document");
  }
  for (const format of ["html", "docx", "pdf"]) {
    const converted = await runSofficeFileCli(["--convert-to", format, "/input.docx"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(converted.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/input." + format);
    expect(new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes)).toContain(format === "pdf" ? "%PDF-1.7" : "Packed document");
  }
  await writeFuseFile(fs, "/slides.pptx", createStoredZipArchive({"ppt/slides/slide1.xml": new TextEncoder().encode("<p:sp><a:p><a:t>Packed slides</a:t></a:p></p:sp>")}));
  for (const format of ["txt", "html", "docx", "pdf"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/slides.pptx"], {filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/slides." + format);
    expect(new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(bytes).get("word/document.xml") : bytes)).toContain(format === "pdf" ? "%PDF-1.7" : "Packed slides");
  }
  let docxText = "";
  const docxCat = await runSofficeFileCli(["--cat", "/input.docx"], {filesystem,
    stdout: {async write(bytes) {docxText += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docxCat.exitCode).toBe(0); expect(docxText).toContain("Packed document");
  const docxTextConversion = await runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {filesystem,
    stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
  expect(docxTextConversion.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/input.txt"))).toContain("Caller-backed text");
  await writeFuseFile(fs, "/scalar.ods", createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row table:number-rows-repeated="100"><table:table-cell office:value-type="string"><text:p>Packed ODS</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>')}));
  for (const format of ["csv", "xlsx"]) {
    const result = await runSofficeFileCli(["--convert-to", format, "/scalar.ods"], {filesystem,
      stdout: {async write() {}}, stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}});
    expect(result.exitCode).toBe(0);
    const bytes = await readFuseFile(fs, "/scalar." + format);
    if (format === "csv") expect(new TextDecoder().decode(bytes)).toBe('"Packed ODS"\n'.repeat(100));
    else expect(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/sharedStrings.xml"))).toContain("Packed ODS");
  }
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["book.csv", "book.docx", "book.html", "book.pdf", "book.txt", "book.xlsx", "input.csv", "input.docx", "input.html", "input.md", "input.pdf", "input.txt", "input.xlsx", "office.docx", "office.html", "office.odt", "office.pdf", "scalar.csv", "scalar.ods", "scalar.xlsx", "slides.docx", "slides.html", "slides.pdf", "slides.pptx", "slides.txt"]);
});
