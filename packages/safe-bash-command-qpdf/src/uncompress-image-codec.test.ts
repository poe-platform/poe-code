import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-cmykjpeg.pdf", import.meta.url));
function images(bytes: Uint8Array) {
  return [...PdfDocument.load(bytes).cos.objects.values()].flatMap(({ value }) => {
    if (value.kind !== "stream") return [];
    const filter = dictGet(value.dict, "Filter");
    return filter?.kind === "name" && filter.decoded === "DCTDecode" ? [Buffer.from(value.rawBytes)] : [];
  });
}
for (const route of ["command", "async", "sync"]) for (const split of [false, true]) it(`${route}: uncompress preserves JPEG encoding (split=${split})`, async () => {
  const files = new Map<string, Uint8Array>([["in.pdf", input]]);
  const args = ["in.pdf", "--stream-data=uncompress", ...(split ? ["--split-pages"] : []), "out.pdf"];
  const output = split ? "out-1.pdf" : "out.pdf";
  if (route === "command") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
    assert.equal(result.exitCode, 0);
    files.set(output, await readFuseFile(fs, `/${output}`));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.ok(images(input).length);
  assert.deepEqual(images(files.get(output)!), images(input));
});
