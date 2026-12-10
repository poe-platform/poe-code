import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosString, dictSet, decodePdfString } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const retained of [false, true]) for (const mode of ["select", "other", "collate", "empty", "remove", "absent"]) {
  it(`preserves primary document information for ${mode} (${retained ? "retained" : "memory"})`, async () => {
    const primary = PdfDocument.create(), other = PdfDocument.create();
    for (let i = 0; i < 5; i++) primary.addPage();
    other.addPage(); other.setTitle("Other title");
    const expected = {
      Title: "A title", Author: "Ann Author", Subject: "Subj", Keywords: "k1, k2", Creator: "anonymous",
      Producer: "Original producer", CreationDate: "D:20000101000000Z", ModDate: "D:20260101000000Z",
      Custom: "Custom value", Empty: "", Unicode: "Zażółć",
    };
    const info = primary.cos.resolveDict(primary.cos.infoRef)!;
    for (const [key, value] of Object.entries(expected)) dictSet(info, key, primary.cos.allocateObject(cosString(value)));
    if (mode === "absent") primary.cos.infoRef = undefined;
    const files = new Map([["in.pdf", primary.save()], ["other.pdf", other.save()]]);
    const args = [mode === "empty" ? "--empty" : "in.pdf", ...(mode === "remove" ? ["--remove-info"] : []),
      ...(mode === "collate" ? ["--collate"] : []), "--pages", ...(mode === "other" || mode === "empty" ? [] : [".", "1-3"]),
      ...(mode === "other" || mode === "empty" || mode === "collate" ? ["other.pdf", "1"] : []), "--", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const carrier = createCommandArguments(args);
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(Buffer.from(bytes).toString()); } } });
      assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/out.pdf");
    } else {
      const result = await runQpdfCli(args, files); assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
    }
    const result = PdfDocument.load(output), actual = result.cos.resolveDict(result.cos.infoRef);
    if (mode === "absent") assert.equal(actual, undefined);
    else {
      const values = Object.fromEntries((actual?.entries ?? []).map(entry => {
        const value = result.cos.resolve(entry.value);
        assert.equal(value?.kind, "string");
        return [entry.key.decoded, value?.kind === "string" ? decodePdfString(value) : undefined];
      }));
      assert.deepEqual(values, mode === "empty" ? { Producer: "@poe-code/pdf-ast" } : mode === "remove" ? { ModDate: expected.ModDate } : expected);
    }
    assert.equal(result.getPageCount(), mode === "collate" ? 4 : mode === "other" || mode === "empty" ? 1 : 3);
  });
}
