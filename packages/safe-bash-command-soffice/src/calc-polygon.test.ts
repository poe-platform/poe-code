import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// sc/qa/unit/data/ods/tdf137216_HideCol.ods. Only whitespace-only text
// directly in Default's header/footer is removed to isolate polygon handling.
// Includes the original million repeated empty trailing rows.
const original = readFileSync(new URL("./fixtures/cell-polygon.ods", import.meta.url));
for (const route of ["async", "command"]) for (const point of ["6506,1079", "4000,200"]) {
  it(`rejects unsupported cell-anchored ODS polygons without publishing PDF (${route}, ${point})`, async () => {
    const entries = readZipArchiveEntries(original);
    const content = new TextDecoder().decode(entries.get("content.xml")!);
    assert.ok(content.includes("6506,1079"));
    entries.set("content.xml", new TextEncoder().encode(content.replace("6506,1079", point)));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match("stderr" in result ? result.stderr : stderr, /Unsupported ODS polygon.*Sheet1.*PDF export would lose shapes/);
    assert.equal(files.has("/out/input.pdf"), false);
    await assert.rejects(readFuseFile(fs, "/out/input.pdf"));
    assert.deepEqual(files.get("/input.ods"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
    // A failed conversion must also leave an existing destination untouched.
    const previous = new TextEncoder().encode("existing PDF");
    files.set("/out/input.pdf", previous);
    await mkdirFusePath(fs, "/out", { recursive: true });
    await writeFuseFile(fs, "/out/input.pdf", previous);
    const retry = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.notEqual(retry.exitCode, 0);
    assert.deepEqual(files.get("/out/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/out/input.pdf"), previous);
  });
}
