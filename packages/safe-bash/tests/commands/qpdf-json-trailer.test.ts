import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosBool, cosDict, cosString, dictGet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands, toByteSource } from "../../src/index.js";
import { createQpdfCommand } from "../../src/commands/qpdf/index.js";

test("qpdf JSON updates retain document identity and application trailer graphs", async () => {
  const original = PdfDocument.create(); original.addPage(); original.setTitle("Trailer identity");
  original.cos.idArray = cosArray([cosString("original-id"), cosString("revision-id")]);
  const record = original.cos.allocateObject(cosDict({ Record: cosString("000731") }));
  original.cos.trailer = cosDict({ QAFlag: cosBool(true), QAAudit: cosArray([record]) });
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/input.pdf", original.save());
    await writeFuseFile(fs, "/empty.json", new TextEncoder().encode('{"qpdf":[{"jsonversion":2},{}]}'));
    const exported = await shell.exec("qpdf --json --json-stream-data=inline /input.pdf > /full.json");
    assert.equal(exported.exitCode, 0, exported.stderr);
    for (const mode of ["empty", "full"]) for (const route of ["shell", "command"]) {
      const args = ["/input.pdf", `--update-from-json=/${mode}.json`, "/output.pdf"];
      if (route === "shell") {
        const result = await shell.exec("qpdf " + args.join(" "));
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
      } else {
        const errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args, fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(5000),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString()); assert.equal(Buffer.concat(errors).toString(), "");
      }
      const output = PdfDocument.load(await readFuseFile(fs, "/output.pdf"));
      const id = output.cos.idArray?.items[0]; assert.equal(id?.kind, "string");
      if (id?.kind !== "string") throw new Error("missing document ID");
      assert.equal(new TextDecoder().decode(id.bytes), "original-id");
      const flag = dictGet(output.cos.trailer!, "QAFlag");
      assert.equal(flag?.kind, "boolean"); if (flag?.kind === "boolean") assert.equal(flag.value, true);
      const audit = output.cos.resolveArray(dictGet(output.cos.trailer!, "QAAudit"));
      assert.ok(audit);
      const entry = output.cos.resolveDict(audit.items[0]); assert.ok(entry);
      const value = dictGet(entry, "Record"); assert.equal(value?.kind, "string");
      if (value?.kind === "string") assert.equal(new TextDecoder().decode(value.bytes), "000731");
      assert.equal(output.getMetadata().title, "Trailer identity"); assert.equal(output.getPageCount(), 1);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
