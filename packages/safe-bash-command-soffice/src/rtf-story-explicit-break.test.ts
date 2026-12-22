import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

const routes = ["sync", "soffice"] as const;
async function convert(content: string, kind: string, route: typeof routes[number] | "async" | "file" | "libreoffice") {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\dntblnsbdb\paperw12240\paperh15840\margl1440\margr7200\margt1440\margb1440\headery720\footery720 `
    + (kind === "body" ? `\\pard\\f0\\fs48 ${content}\\par` : `{\\${kind}\\pard\\f0\\fs48 ${content}\\par}\\pard\\f0\\fs24 Body\\par`) + "}");
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"], original = input.slice();
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const command = route === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand();
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await command.execute({command: command.name,
        cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const [route, reference] of [["async", "sync"], ["file", "soffice"], ["libreoffice", "soffice"]] as const)
it(`preserves explicit RTF breaks through the ${route} wrapper`, async () => {
  const content = String.raw`{\header\pard\f0\fs48 \ul H H   \line \ulwave H   \par H}{\footer\pard\f0\fs48 \ul H H   \line \ulwave H   \par H}\ul H H   \line \ulwave H   \par H`;
  assert.deepEqual(await convert(content, "body", route), await convert(content, "body", reference));
});

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2), Arial 24pt:
// HHHH at x=72 ends at 141.400; the wave completes its half-wave at 144.900.
// These limits are unchanged by the three authored blanks before line/par.
for (const route of routes) for (const kind of ["header", "footer", "body"])
for (const boundary of ["line", "par"]) for (const underline of ["ul", "ulwave", "ulnone"])
for (const spaces of [1, 3]) it(`ends ${kind} ${underline} before ${spaces} trailing blanks at ${boundary} (${route})`, async () => {
  const display = await convert(`\\${underline} HHHH${" ".repeat(spaces)}\\${boundary} HHHH`, kind, route);
  const glyphs = display.glyphs.filter(g => g.fontSize === 24);
  assert.equal(glyphs.filter(g => g.unicode !== " ").map(g => g.unicode).join(""), "HHHHHHHH");
  const paths = display.paths;
  if (underline === "ulnone") { assert.equal(paths.length, 0); return; }
  assert.equal(paths.length, 2);
  for (const path of paths) {
    const start = path.segments[0]!, end = path.segments.at(-1)!;
    assert.ok(start.kind === "move" && "x" in end);
    assert.ok(Math.abs(start.x - (kind === "body" ? 72.1 : 72)) < 0.05);
    assert.ok(Math.abs(end.x - ((underline === "ul" ? 141.4 : 144.9) + (kind === "body" ? 0.1 : 0))) < 0.2, `underline ends at ${end.x}`);
  }
  if (kind !== "body") assert.equal(glyphs.filter(g => g.unicode === " ").length, spaces, "authored blanks remain in the PDF");
});

for (const route of routes) for (const kind of ["header", "footer"])
for (const boundary of ["line", "par"]) for (const underline of ["ul", "ulwave"])
it(`preserves ${kind} internal spaces and scoped ${underline} at ${boundary} (${route})`, async () => {
  const display = await convert(`\\${underline} H H{\\b  }{\\i  } \\${boundary} H`, kind, route);
  const glyphs = display.glyphs.filter(g => g.fontSize === 24);
  assert.equal(glyphs.map(g => g.unicode).join(""), "H H   H");
  assert.equal(display.paths.length, 2, "space-only scoped runs do not paint decoration");
  const [start, ...segments] = display.paths[0]!.segments, end = segments.at(-1)!;
  assert.ok(start?.kind === "move" && "x" in end);
  const last = glyphs[2]!, right = last.matrix[4] + last.advanceWidth;
  assert.ok(Math.abs(start.x - 72) < 0.05);
  assert.ok(underline === "ul" ? Math.abs(end.x - right) < 0.05 : end.x >= right && end.x < right + 5.2,
    "one underline spans the internal space and stops at the last H");
});

it("keeps trailing decoration at automatic style-boundary wraps", () => {
  const lines = new DocxStoryLines(45, 792);
  lines.add("H ", {size: 24, fontFamily: "Arial", underline: true});
  lines.add("HH", {size: 24, fontFamily: "Arial", underline: 4});
  lines.endLine();
  const first = lines.lines[0]!.runs[0]!;
  assert.ok("text" in first);
  assert.equal(first.text, "H ");
  assert.equal(first.underline, true);
});
