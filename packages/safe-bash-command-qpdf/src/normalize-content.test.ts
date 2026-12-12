import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const contents = ["q\r\n1 0 0 1 0 0 cm\r\n0 0 10 10 re f\r\nQ", "q\r0 1 0 rg\r10 10 20 20 re\rf Q", "q\rBI /W 3 /H 1 /BPC 8 /CS /G ID \r\n\r EI\rQ"];
const normalized = ["q\n1 0 0 1 0 0 cm\n0 0 10 10 re f\nQ", "q\n0 1 0 rg\n10 10 20 20 re\nf Q", "q\nBI /W 3 /H 1 /BPC 8 /CS /G ID \r\n\r EI\nQ"];
for (const route of ["buffered", "sync", "retained"]) it(`${route}: uncompress preserves content unless normalization is requested`, async () => {
  const original = new TextEncoder().encode("q\r\n1 0 0 1 0 0 cm\r\nQ\r\n");
  const normalizedBytes = new TextEncoder().encode("q\n1 0 0 1 0 0 cm\nQ\n");
  const document = PdfDocument.create(), page = document.addPage();
  dictSet(page.pageDict, "Contents", document.cos.allocateObject(cosStream(original, { compress: true })));
  const input = document.save();
  // Native QPDF 12.4.2: uncompress changes encoding; QDF also normalizes by default.
  for (const [flags, expected] of [
    [["--stream-data=uncompress"], original],
    [["--stream-data=uncompress", "--normalize-content=n"], original],
    [["--stream-data=uncompress", "--normalize-content=y"], normalizedBytes],
    [["--qdf"], normalizedBytes],
    [["--qdf", "--normalize-content=n"], original]
  ] as const) {
    const files = new Map([["in.pdf", input]]), args = ["in.pdf", ...flags, "out.pdf"];
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
      assert.equal(result.exitCode, 0);
      files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const output = PdfDocument.load(files.get("out.pdf")!);
    const contents = output.cos.resolve(dictGet(output.getPages()[0]!.pageDict, "Contents"));
    const stream = contents?.kind === "array" ? output.cos.resolve(contents.items[0]) : contents;
    if (stream?.kind !== "stream") assert.fail("Missing content stream");
    assert.equal(dictGet(stream.dict, "Filter"), undefined);
    assert.deepEqual(output.cos.decodeStream(stream), expected, flags.join(" "));
    assert.deepEqual(files.get("in.pdf"), input);
  }
});

for (const compressed of [false, true]) for (const path of ["buffered", "sync", "retained"]) for (const split of [false, true]) for (const normalize of [false, true]) {
  it(`${path} (compressed=${compressed}): ${normalize ? "normalizes" : "preserves"} CRLF and CR content in ${split ? "split" : "ordinary"} output`, async () => {
    const document = PdfDocument.create();
    for (const content of contents) {
      const page = document.addPage();
      const stream = document.cos.allocateObject(cosStream(new TextEncoder().encode(content), { compress: compressed }));
      dictSet(page.pageDict, "Contents", compressed ? cosArray([stream]) : stream);
    }
    const input = document.save(), files = new Map([["in.pdf", input]]);
    const args = ["in.pdf", `--normalize-content=${normalize ? "y" : "n"}`, ...(split ? ["--split-pages=1"] : []), "out.pdf"];
    const names = split ? ["out-1.pdf", "out-2.pdf", "out-3.pdf"] : ["out.pdf"];
    if (path === "retained") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      for (const name of names) files.set(name, await readFuseFile(fs, `/${name}`));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else assert.equal((await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files)).exitCode, 0);
    const output = names.flatMap(name => {
      const document = PdfDocument.load(files.get(name)!);
      return document.getPages().map(page => {
        const contents = document.cos.resolve(dictGet(page.pageDict, "Contents"));
        const stream = contents?.kind === "array" ? document.cos.resolve(contents.items[0]) : contents;
        assert.equal(stream?.kind, "stream");
        if (stream?.kind !== "stream") throw new Error("Missing content stream");
        return document.cos.decodeStream(stream);
      });
    });
    assert.deepEqual(output, (normalize ? normalized : contents).map(content => new TextEncoder().encode(content)));
    assert.deepEqual(files.get("in.pdf"), input);
  });
}
