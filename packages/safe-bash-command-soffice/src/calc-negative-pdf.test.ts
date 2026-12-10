import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// sc/qa/unit/data/ods/opencl/math/Ceil.ods (MPL-2.0).
// SHA256 b75cc5ff4afd7ce25d6cf0de1175dcf9178899b8d1bdeb1603b9c38ad68c8815
const input = readFileSync(new URL("./fixtures/ceil.ods", import.meta.url));
for (const route of ["sdk", "command"]) {
  test(`Calc prints fitting negative decimals with ASCII minus (${route})`, async () => {
    const files = new Map<string, Uint8Array>([["/input.ods", input]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "sdk" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
    for (const value of ["-8945.0000000000", "-13285.0000000000", "11797.0000000000", "40958.0000000000"]) assert.ok(text.includes(value), text);
    assert.ok(!text.includes("#"), text);
    assert.ok(!text.includes("−"), text);
  });
}
