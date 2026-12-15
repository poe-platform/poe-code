import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

async function convert(content: string, width: number, story: string, route: string) {
  const paragraph = String.raw`\pard\f0\fs48 ${content}\par`;
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}\dntblnsbdb\paperw12240\paperh15840\margl1440\margr${10800 - width * 20}\margt1440\margb1440\headery720\footery720 ${story === "body" ? paragraph : `{\\${story} ${paragraph}}\\pard\\f0\\fs24 Body\\par`}}`);
  const fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input.slice()]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(files.get("/input.rtf"), input);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const lines = new Map<number, string>();
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
      if (glyph.fontSize === 24) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    }
    return [...lines.values()].map(line => line.trimEnd());
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2): Arial 24pt,
// 180pt text width. The 110.64pt joined phrase fits a whole line.
for (const route of ["command", "async", "sync"]) {
  for (const story of ["body", "header", "footer"]) {
    it(`keeps an RTF hard space within a word in ${story} (${route})`, async () => {
      assert.deepEqual(await convert(String.raw`XXXX HHH\~HHH`, 180, story, route), ["XXXX", "HHH\u00a0HHH"]);
    });
    it(`still wraps at an ordinary space in ${story} (${route})`, async () => {
      assert.deepEqual(await convert("XXXX HHH HHH", 180, story, route), ["XXXX HHH", "HHH"]);
    });
  }
  for (const width of [120, 180, 300]) {
    it(`keeps surrounding body words separate at ${width}pt (${route})`, async () => {
      assert.deepEqual(await convert(String.raw`XXXX HHH\~HHH XXXX`, width, "body", route),
        width < 300 ? ["XXXX", "HHH\u00a0HHH", "XXXX"] : ["XXXX HHH\u00a0HHH XXXX"]);
    });
  }
  it(`keeps a joined phrase across scoped styles (${route})`, async () => {
    assert.deepEqual(await convert(String.raw`XXXX HHH{\b\~H{\i H}H} XXXX`, 180, "body", route),
      ["XXXX", "HHH\u00a0HHH", "XXXX"]);
  });
  it(`splits an overlong joined phrase without losing hard spaces (${route})`, {timeout: 5000}, async () => {
    const lines = await convert(String.raw`HHH\~HHH\~HHH\~HHH`, 90, "body", route);
    assert.ok(lines.length > 1);
    assert.ok(lines.every(line => line.length > 0 && line.length <= 6));
    assert.equal(lines.join(""), "HHH\u00a0HHH\u00a0HHH\u00a0HHH");
  });
}

for (const failure of ["input limit", "output limit", "cancellation"] as const) {
  it(`preserves source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\dntblnsbdb\fs48 XXXX HHH\~HHH}`);
    const previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel nonbreaking text");
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""),
        stdout: {async write() { if (failure === "cancellation") controller.abort(reason); }}, stderr: {async write() {}}}),
      error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}
