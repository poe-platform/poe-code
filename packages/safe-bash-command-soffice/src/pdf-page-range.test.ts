import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// LibreOffice column-style.xlsx with only the worksheet drawing element removed.
const fixtures = {
  xlsx: readFileSync(new URL("./fixtures/pdf-page-range-nochart.xlsx", import.meta.url)),
  txt: encode("First page")
};

for (const [extension, input] of Object.entries(fixtures))
for (const route of ["map", "retained", "command"])
for (const seeded of [false, true])
it(`${route} ${extension} rejects an empty PDF page selection (existing output: ${seeded})`, async () => {
  assert.ok(input.length < 16384);
  const path = `/input.${extension}`, output = "/out/input.pdf", seed = encode("QA destination sentinel");
  const files = new Map([[path, input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, path, input);
  await mkdirFusePath(fs, "/out");
  if (seeded) { files.set(output, seed); await writeFuseFile(fs, output, seed); }
  const args = ["--headless", "--convert-to", `pdf:${extension === "xlsx" ? "calc" : "writer"}_pdf_Export:{"PageRange":{"type":"string","value":"2"}}`, "--outdir", "/out", path];
  let stderr = "", stdout = "";
  const sinks = { stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  const result = route === "map" ? await runSofficeCli(args, files)
    : route === "retained" ? await runSofficeFileCli(args, { filesystem:fs, ...sinks })
    : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks });
  assert.equal(result.exitCode, 1);
  assert.ok(String("stderr" in result ? result.stderr : stderr).includes("PageRange"), String("stderr" in result ? result.stderr : stderr));
  assert.equal("stdout" in result ? result.stdout : stdout, "");
  if (route === "map") assert.deepEqual(files.get(output), seeded ? seed : undefined);
  else if (seeded) assert.deepEqual(await readFuseFile(fs, output), seed);
  else await assert.rejects(statFusePath(fs, output), { code: "ENOENT" });
});

for (const route of ["map", "retained", "command"])
for (const page of [1, 2]) it(`${route} exports the requested spreadsheet PDF page ${page}`, async () => {
  const input = readFileSync(new URL("./fixtures/column-style.xlsx", import.meta.url));
  const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files)).exitCode, 0);
  const original = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(original.pageCount, 2);
  await writeFuseFile(fs, "/input.xlsx", input);
  const args = ["--convert-to", `pdf:calc_pdf_Export:{"PageRange":"${page}"}`, "/input.xlsx"];
  const sinks = { stdout: { async write() {} }, stderr: { async write() {} } };
  const result = route === "map" ? await runSofficeCli(args, files)
    : route === "retained" ? await runSofficeFileCli(args, { filesystem:fs, ...sinks })
    : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks });
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(route === "map" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).extractText(), original.getPage(page - 1).extractText());
  assert.deepEqual(pdf.getPage(0).getContentAst(), original.getPage(page - 1).getContentAst());
});
