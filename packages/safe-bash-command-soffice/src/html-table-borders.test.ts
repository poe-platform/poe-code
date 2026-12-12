import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM controls: omitted/zero borders have no strokes;
// border=1 retains visible borders. Width, color and table layout are separate.
for (const route of ["command", "file", "async", "sync"] as const) {
  for (const border of ["", ' border="0"', ' border="1"']) {
    test(`HTML table borders ${border || "omitted"} (${route})`, async () => {
      const source = new TextEncoder().encode(`<html><body><table${border}><tr><td>Alpha</td><td>Beta</td></tr><tr><td>Gamma</td><td>Delta</td></tr></table></body></html>`);
      const files = new Map([["/input.html", source.slice()]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.html", source);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } };
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
          await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      const memoryRoute = route === "sync" || route === "async";
      assert.deepEqual(memoryRoute ? files.get("/input.html") : await readFuseFile(fs, "/input.html"), source);
      const pdf = PdfDocument.load(memoryRoute ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "AlphaBetaGammaDelta");
      const strokes = display.paths.filter(path => path.strokeColor);
      if (border === ' border="1"') assert.ok(strokes.length > 0, "authored borders remain visible");
      else assert.equal(strokes.length, 0, "unrequested table borders must not be painted");
    });
  }
}
