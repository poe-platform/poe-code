import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
  if (route === "buffered") {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.ods"), input);
    return files.get("/out/input.pdf")!;
  }
  const fs = new MemoryFileSystem();
  await fs.writeFile("/input.ods", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await fs.readFile("/input.ods"), input);
  return fs.readFile("/out/input.pdf");
}

// LibreOffice core (MPL-2.0), sc/qa/unit/data/ods/
// tdf88782_AutofillLinearNumbersInMergedCells.ods, revision
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256:
// 493bd9eb57c18bc7ce75a31546e0155c12a8a89524755319ebdfe757eabee2d9.
// The filled control changes only AF52 to 123, splitting its repeated cell run.
it("omits an empty automatic ODS page and preserves a populated continuation", async () => {
  const outputs = [];
  for (const name of ["merged-autofill", "merged-autofill-filled"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.ods`, import.meta.url)));
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    outputs.push(PdfDocument.load(bytes));
  }
  const [original, filled] = outputs;
  assert.equal(original!.pageCount, 5);
  assert.equal(filled!.pageCount, 6);
  assert.ok(filled!.getPage(5).extractText().includes("123"));
  for (let page = 0; page < 5; page++) {
    assert.equal(original!.getPage(page).extractText(), filled!.getPage(page).extractText());
    assert.deepEqual(original!.getPage(page).evaluateDisplayList().paths, filled!.getPage(page).evaluateDisplayList().paths);
  }
});
