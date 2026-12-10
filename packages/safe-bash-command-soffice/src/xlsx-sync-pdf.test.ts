import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/data/xlsx/secondary_axis_title_default_rotation.xlsx.
// primary-axis.xlsx retains only its primary lineChart group.
for (const fixture of ["secondary-axis", "primary-axis"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  for (const existing of [false, true]) test(`sync refuses ${fixture} PDF without changing files (existing=${existing})`, () => {
    const files = new Map([["/input.xlsx", input.slice()]]);
    if (existing) files.set("/out/input.pdf", new TextEncoder().encode("existing PDF"));
    const before = new Map(files);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
    assert.deepEqual(files, before);
    assert.deepEqual(files.get("/input.xlsx"), input);
  });

  for (const route of fixture === "primary-axis" ? ["async", "command"] : []) test(`${route} preserves ${fixture} PDF behavior`, async () => {
    const previous = new TextEncoder().encode("existing PDF");
    const files = new Map([["/input.xlsx", input.slice()], ["/out/input.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/out");
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    });
    const output = route === "async" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(output);
    assert.ok(Array.from({ length: pdf.pageCount }, (_, index) => pdf.getPage(index).evaluateDisplayList()).some(page => page.images.length > 0), "chart is rendered");
    assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
  });

  test(`sync and async ${fixture} CSV still agree`, async () => {
    const sync = new Map([["/input.xlsx", input.slice()]]), async = new Map(sync);
    const args = ["--convert-to", "csv", "/input.xlsx"];
    assert.equal(runSofficeCliSync(args, sync).exitCode, 0);
    assert.equal((await runSofficeCli(args, async)).exitCode, 0);
    assert.deepEqual(sync, async);
    assert.ok(new TextDecoder().decode(sync.get("/input.csv")).includes("col1"));
  });
}
