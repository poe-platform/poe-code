import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosDict, cosName, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";

for (const retained of [false, true]) for (const metadata of ["dated", "producer", "empty", "absent"] as const) {
  it(`preserves ${metadata} document information through ${retained ? "retained" : "in-memory"} splitting`, async () => {
    const doc = PdfDocument.create();
    for (let page = 1; page <= 2; page++) doc.addPage([100 + page, 200]);
    const values: Record<string, PdfCosNode> = metadata === "dated" || metadata === "producer" ? {
      Title: cosString("Report"), Author: cosString("Ada"), Subject: cosString(""),
      Keywords: cosString("alpha, beta"), Creator: cosString("Archive"),
      CreationDate: cosString("D:20240102030405Z"), ModDate: cosString("D:20240203040506Z"),
      Trapped: cosName("False"), ArchiveId: cosString("record-123"),
      ...(metadata === "producer" ? { Producer: cosString("Original producer") } : {}),
    } : {};
    const info = cosDict(values);
    for (const key of ["ModDate", "ArchiveId"]) {
      const value = dictGet(info, key);
      if (value) dictSet(info, key, doc.cos.allocateObject(value));
    }
    if (metadata === "absent") doc.cos.infoRef = undefined;
    else doc.cos.setObject(doc.cos.infoRef!.objectNumber, info, 0);
    const input = doc.save(), args = ["in.pdf", "page-%d.pdf"];
    const files = new Map([["in.pdf", input]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const arguments_ = createCommandArguments(args);
    const result = retained ? await createPdfseparateCommand().execute({
      command: "pdfseparate", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    }) : await runPdfseparateCli(args, files);
    assert.equal(result.exitCode, 0);
    for (let page = 1; page <= 2; page++) {
      const output = PdfDocument.load(retained ? await readFuseFile(fs, `/page-${page}.pdf`) : files.get(`page-${page}.pdf`)!);
      assert.equal(output.pageCount, 1);
      assert.equal(output.getPage(0).getSize().width, 100 + page);
      const copied = output.cos.resolveDict(output.cos.infoRef);
      if (metadata === "absent") assert.equal(output.cos.infoRef, undefined);
      else {
        assert.ok(copied);
        assert.deepEqual(copied.entries.map(entry => entry.key.decoded).sort(), Object.keys(values).sort());
        for (const [key, value] of Object.entries(values)) {
          const actual = output.cos.resolve(dictGet(copied, key));
          assert.equal(actual?.kind, value.kind, key);
          if (actual?.kind === "string" && value.kind === "string") assert.equal(decodePdfString(actual), decodePdfString(value), key);
          if (actual?.kind === "name" && value.kind === "name") assert.equal(actual.decoded, value.decoded, key);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.equal(files.get("in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
