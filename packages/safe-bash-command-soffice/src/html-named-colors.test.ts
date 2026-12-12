import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const html = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
  '<p style="color:ReD">Red <span>Inherited</span> <span style="color:blue">Blue</span> RedAgain ' +
  '<span style="color:invalid">Fallback</span> <span style="color:#008000">HexGreen</span></p>' +
  '<p style="color:green">Green</p><p style="color:cornflowerblue">Cornflower</p>' +
  '<p style="color:invalid">Default</p></body></html>';
// Recorded from createWorkerConverter().convert(html, { inputFormat: "html", outputFormat: "pdf" })
// in @matbee/libreoffice-converter@2.7.2 (LibreOffice WASM 24.8.8); all 62 visible glyphs match.
const runs = [
  ["Red Inherited", [255, 0, 0]], ["Blue", [0, 0, 255]], ["RedAgain Fallback", [255, 0, 0]],
  ["HexGreen Green", [0, 128, 0]], ["Cornflower", [100, 149, 237]], ["Default", [0, 0, 0]]
] as const;

for (const mode of ["command", "file", "async", "sync"] as const) {
  test(`HTML named colors preserve PDF paint, inheritance and overrides (${mode})`, async () => {
    const input = new TextEncoder().encode(html);
    const files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) :
        mode === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr }) :
        await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(files.get("/input.html"), input);
      const pdf = PdfDocument.load(mode === "command" || mode === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
      assert.deepEqual(glyphs.map(glyph => [glyph.unicode, [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255))]),
        runs.flatMap(([text, color]) => Array.from(text).filter(char => char.trim()).map(char => [char, color])));
    } finally { await fs.destroy(); }
  });
}

test("named colors honor escaped identifiers, hex controls and importance", () => {
  for (const style of [
    "color:red", "color:ReD", String.raw`color:r\65 d`,
    "color:invalid !important; color:red", "color:red !important; color:blue",
    "color:blue !important; color:red !important", "color:red;color:#f00",
    "color:#f00;color:invalid", "color:red;color:#xyz", "color:red;color:#12345",
    "color:red;color:blue extra"
  ]) assert.equal(parseHtmlBlocks(`<p style="${style}">Red</p>`)[0]?.styles?.[0]?.color, "ff0000", style);
});

test("unsupported color identifiers preserve inherited paint without claiming importance", () => {
  for (const name of ["invalid", "constructor", "__proto__", "toString", "transparent", "rebeccapurple", "grey"]) {
    const [block] = parseHtmlBlocks(`<p style="color:#123456"><span style="color:${name}">Inherited</span><span style="color:${name}!important;color:red">Red</span></p>`);
    assert.deepEqual(block?.styles?.map(style => style.color), ["123456", "ff0000"], name);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`named colors preserve source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(html), previous = new TextEncoder().encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.html", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel HTML PDF");
      const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
      await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally { await fs.destroy(); }
  });
}
