import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice (MPL-2.0), sc/qa/unit/data/xls/opencl/statistical/CritBinom.xls,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
const original = readFileSync(new URL("./fixtures/CritBinom.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "f1c3144858c8deeeb520ce59d3bac3ca491f6339c7ebf68b196e3712a573e4e0");
assert.equal(original.subarray(2469, 2476).toString(), "GENERAL");
const sentinel = new TextEncoder().encode("existing destination");

for (const route of ["map", "file", "command"]) test(`fits XLS General case variants through ${route} PDF conversion`, async () => {
  let reference: Uint8Array | undefined;
  for (const pattern of ["General", "GENERAL", "gEnErAl"]) {
    const input = new Uint8Array(original);
    input.set(new TextEncoder().encode(pattern), 2469);
    const files = new Map([["/input.xls", input], ["/out/input.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    await mkdirFusePath(fs, "/out", { recursive: true });
    await writeFuseFile(fs, "/out/input.pdf", sentinel);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "map" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...sinks }) :
      await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "map" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    const pdf = PdfDocument.load(output);
    const text = pdf.extractPages().flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join("\n");
    for (const value of ["0.964238", "0.894665", "0.468328", "0.622141"]) assert.ok(text.includes(value), text);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
  }
});

test("XLS case variants preserve values, formulas and non-PDF exports; sync refuses without overwriting", async () => {
  const references = new Map<string, unknown>();
  for (const pattern of ["General", "GENERAL", "gEnErAl"]) {
    const input = new Uint8Array(original);
    input.set(new TextEncoder().encode(pattern), 2469);
    for (const format of ["csv", "html", "xlsx"]) {
      const files = new Map([["/input.xls", input]]);
      const result = await runSofficeCli(["--convert-to", format, "/input.xls"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = files.get(`/input.${format}`)!;
      const content = format === "xlsx" ? XLSX.read(output, { type: "array" }).Sheets : new TextDecoder().decode(output);
      if (references.has(format)) assert.deepEqual(content, references.get(format));
      references.set(format, content);
      if (format === "xlsx") {
        const source = XLSX.read(input, { type: "array" }), converted = XLSX.read(output, { type: "array" });
        for (const name of source.SheetNames) for (const [address, cell] of Object.entries(source.Sheets[name]!)) {
          if (address.startsWith("!") || cell.t !== "n") continue;
          assert.equal(converted.Sheets[name]![address]?.v, cell.v, address);
          assert.equal(converted.Sheets[name]![address]?.f, cell.f, address);
        }
      }
    }
    const files = new Map([["/input.xls", input], ["/input.pdf", sentinel]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.xls"], files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("asynchronous runSofficeCli"));
    assert.deepEqual(files.get("/input.pdf"), sentinel);
  }
});
