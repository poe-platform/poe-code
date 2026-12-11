import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, mkdirFusePath, readFuseDirectory, statFusePath, linkFusePath, symlinkFusePath, renameFusePath, setattrFusePath, resolveFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli, runSofficeCliSync, createStoredZipArchive } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sample = await readFile(new URL("./fixtures/rtf/single-paragraph.docx", import.meta.url));

async function readRtf(bytes: Uint8Array, format: "text" | "html" = "text") {
  let result = "";
  for await (const chunk of renderRtf(toByteSource(bytes), { format, signal: new AbortController().signal })) result += decoder.decode(chunk);
  return result;
}

for (const filter of ["rtf", "rtf:Rich Text Format"]) it(`exports the public DOCX sample with ${filter}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", sample);
  await writeFuseFile(fs, "/input.rtf", encoder.encode("old destination"));
  let stderr = "", stdout = "";
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", filter, "--outdir", "/", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "convert /input.docx -> /input.rtf using filter : Rich Text Format\n");
  const output = await readFuseFile(fs, "/input.rtf");
  assert.ok(decoder.decode(output).startsWith("{\\rtf1"));
  assert.equal((await readRtf(output)).trim(), "Walking on imported air");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(sample));
});

function docx(body: string, numbering = "") {
  const parts: Record<string, string> = { ...docxMetadata, "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix };
  if (numbering) {
    parts["word/numbering.xml"] = numbering;
    parts["word/_rels/document.xml.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>';
    parts["[Content_Types].xml"] = parts["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, encoder.encode(text)])));
}

it("round trips paragraphs, Unicode, emphasis, lists and tables through an independent RTF reader", async () => {
  const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const list = (id: number, text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const source = docx(p("First paragraph: café 中文 😀 {braces} \\ slash") +
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r></w:p>' +
    p("Normal paragraph") + list(1, "Bullet item") + list(2, "Third item") + list(2, "Fourth item") +
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4320"/><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc>${p("Left cell")}</w:tc><w:tc>${p("Right cell")}</w:tc></w:tr></w:tbl>`,
    '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>' +
    '<w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>');
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = await readRtf(files.get("/input.rtf")!, "html");
  for (const fragment of ["First paragraph: café 中文 😀 {braces} \\ slash", "<strong>Bold</strong>", "<em>italic</em>",
    "<p>Normal paragraph</p>", "Bullet item", "3.", "Third item", "4.", "Fourth item", "<table>", "<td>Left cell", "<td>Right cell"])
    assert.ok(html.includes(fragment), `Missing ${fragment}: ${html}`);
  assert.deepEqual(files.get("/input.docx"), source);
});

it("rejects synchronous RTF conversion instead of writing text with an RTF extension", () => {
  const files = new Map<string, Uint8Array>([["/input.docx", sample], ["/input.rtf", encoder.encode("old")]]);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"), result.stderr);
  assert.equal(decoder.decode(files.get("/input.rtf")), "old");
});

it("rejects unsupported merged tables without replacing output", async () => {
  const source = docx('<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4320"/><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Merged cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>');
  const files = new Map([["/input.docx", source], ["/input.rtf", encoder.encode("saved")]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported RTF table"), result.stderr);
  assert.equal(decoder.decode(files.get("/input.rtf")), "saved");
  assert.deepEqual(files.get("/input.docx"), source);
});

for (const filter of ["rtf:Unknown", "rtf:rtf_Export"]) it(`rejects unrecognized filter ${filter}`, async () => {
  const files = new Map<string, Uint8Array>([["/input.docx", sample], ["/input.rtf", encoder.encode("saved")]]);
  const result = await runSofficeCli(["--convert-to", filter, "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("no export filter"));
  assert.equal(decoder.decode(files.get("/input.rtf")), "saved");
});

for (const name of ["input.txt", "input.xlsx", "input.rtf"]) it(`rejects unimplemented ${name} to RTF routes`, async () => {
  const files = new Map([["/" + name, encoder.encode("saved")]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/" + name], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("no export filter"));
  assert.deepEqual([...files], [["/" + name, encoder.encode("saved")]]);
});

for (const kind of ["file", "symlink", "hardlink"]) it(`retains RTF destination identity, mode and relative paths through ${kind}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/output", { recursive: true });
  await writeFuseFile(fs, "/work/input.docx", sample);
  await writeFuseFile(fs, "/work/output/input.rtf", encoder.encode("saved"));
  await setattrFusePath(fs, "/work/output/input.rtf", { mode: 0o640 });
  if (kind === "hardlink") await linkFusePath(fs, "/work/output/input.rtf", "/alias");
  if (kind === "symlink") {
    await renameFusePath(fs, "/work/output/input.rtf", "/alias");
    await symlinkFusePath(fs, "/alias", "/work/output/input.rtf");
  }
  const before = await resolveFusePath(fs, "/work/output/input.rtf");
  try {
    const result = await runSofficeFileCli(["--convert-to", "rtf", "--outdir", "./output", "../work/input.docx"], {
      filesystem: fs, cwd: "/work", stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decoder.decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const after = await resolveFusePath(fs, "/work/output/input.rtf");
    try {
      assert.equal(after.attr.mode, before.attr.mode);
      assert.equal(await fs.sameInode!(before.ino, after.ino), true);
    } finally { await after.forget(); }
  } finally { await before.forget(); }
  assert.equal((await readRtf(await readFuseFile(fs, kind === "file" ? "/work/output/input.rtf" : "/alias"))).trim(), "Walking on imported air");
  assert.deepEqual(await readFuseFile(fs, "/work/input.docx"), new Uint8Array(sample));
  if (kind === "symlink") assert.equal((await statFusePath(fs, "/work/output/input.rtf", { followFinal: false })).type, "symlink");
});

for (const mode of ["input", "output", "cumulative-output", "cancel", "sink", "malformed", "directory"]) it(`preserves source and destination on RTF ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = mode === "malformed" ? sample.subarray(0, sample.length - 8) : sample;
  await writeFuseFile(fs, "/input.docx", source);
  if (mode === "directory") await mkdirFusePath(fs, "/input.rtf");
  else await writeFuseFile(fs, "/input.rtf", encoder.encode("saved"));
  let stderr = "";
  const files = new Map<string, Uint8Array>([["/input.docx", sample]]);
  let outputSize = 0;
  if (mode === "cumulative-output") {
    assert.equal((await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files)).exitCode, 0);
    outputSize = files.get("/input.rtf")!.length;
  }
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal,
    limits: mode === "input" ? { maxInputBytes: source.length - 1 } : mode === "output" ? { maxOutputBytes: 1 } : mode === "cumulative-output" ? { maxOutputBytes: outputSize } : {},
    stdout: { async write() { if (mode === "cancel") controller.abort(failure); if (mode === "sink") throw failure; } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
  });
  if (mode === "output" || mode === "malformed") {
    assert.equal((await execution).exitCode, 1);
    assert.ok(stderr.includes(mode === "output" ? "outputBytes" : "conversion failed"), stderr);
  } else await assert.rejects(execution, error => mode === "cancel" || mode === "sink" ? error === failure : error instanceof Error);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(source));
  if (mode !== "directory") assert.equal(decoder.decode(await readFuseFile(fs, "/input.rtf")), "saved");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});

it("refuses a concurrent destination replacement during RTF publication", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", sample);
  await writeFuseFile(fs, "/input.rtf", encoder.encode("saved"));
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
      await writeFuseFile(fs, "/input.rtf", encoder.encode("concurrent replacement"));
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decoder.decode(bytes)); } }
  }), { code: "EAGAIN" });
  assert.equal(decoder.decode(await readFuseFile(fs, "/input.rtf")), "concurrent replacement");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(sample));
});

it("charges repeated DOCX operands only once to the input budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", sample);
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx", "/./input.docx"], {
    filesystem: fs, limits: { maxInputBytes: sample.length },
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decoder.decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  assert.equal((await readRtf(await readFuseFile(fs, "/input.rtf"))).trim(), "Walking on imported air");
});
