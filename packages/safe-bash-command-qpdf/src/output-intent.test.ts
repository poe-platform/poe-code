import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// veraPDF-corpus bb75f4f, PDF_A-2b/6.6 Metadata/6.6.2 Metadata streams/
// 6.6.2.3 Schemas/6.6.2.3.1 General/veraPDF test suite 6-6-2-3-1-t02-fail-r.pdf
const input = readFileSync(new URL("./fixtures/output-intent.pdf", import.meta.url));

function profile(bytes: Uint8Array) {
  const doc = PdfDocument.load(bytes), catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const intents = doc.cos.resolve(dictGet(catalog, "OutputIntents"));
  assert.equal(intents?.kind, "array");
  if (intents?.kind !== "array") throw new Error("Missing OutputIntents");
  const intent = doc.cos.resolveDict(intents.items[0])!;
  const stream = doc.cos.resolve(dictGet(intent, "DestOutputProfile"));
  assert.equal(stream?.kind, "stream");
  if (stream?.kind !== "stream") throw new Error("Missing ICC stream");
  return stream;
}

for (const route of ["command", "async", "sync"]) {
  for (const flags of [["--stream-data=uncompress", "--normalize-content=n"], ["--qdf", "--normalize-content=n"], ["--stream-data=uncompress"], ["--qdf"], ["--stream-data=preserve", "--normalize-content=n"], ["--stream-data=compress", "--normalize-content=n"]]) {
    it(`${route} preserves OutputIntent profile bytes with ${flags.join(" ")}`, async () => {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const args = ["in.pdf", ...flags, "out.pdf"];
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { errors.push(bytes); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
      const output = files.get("out.pdf")!, stream = profile(output);
      if (flags[0] === "--stream-data=preserve" || flags[0] === "--stream-data=compress") {
        assert.deepEqual(Buffer.from(stream.rawBytes), Buffer.from(profile(input).rawBytes));
        assert.equal(dictGet(stream.dict, "Filter")?.kind, "name");
      } else {
        assert.equal(dictGet(stream.dict, "Filter"), undefined);
        assert.equal(dictGet(stream.dict, "DecodeParms"), undefined);
        assert.equal(stream.rawBytes.length, 552);
        assert.equal(createHash("sha256").update(stream.rawBytes).digest("hex"), "b047f5cd95f0f62a98ceaede6fc59c4b6a76b29f2c74d6204c30553a073ebf7a");
      }
      const original = PdfDocument.load(input), rewritten = PdfDocument.load(output);
      assert.equal(rewritten.getPageCount(), 1);
      assert.deepEqual(rewritten.getPages()[0]!.getContentAst(), original.getPages()[0]!.getContentAst());
      for (const key of ["Metadata"]) {
        const before = original.cos.resolve(dictGet(original.cos.resolveDict(original.cos.rootRef)!, key));
        const after = rewritten.cos.resolve(dictGet(rewritten.cos.resolveDict(rewritten.cos.rootRef)!, key));
        assert.equal(before?.kind, "stream");
        assert.equal(after?.kind, "stream");
        if (before?.kind === "stream" && after?.kind === "stream") assert.deepEqual(Buffer.from(rewritten.cos.decodeStream(after)), Buffer.from(original.cos.decodeStream(before)));
      }
      assert.deepEqual(files.get("in.pdf"), input);
    });
  }
}
