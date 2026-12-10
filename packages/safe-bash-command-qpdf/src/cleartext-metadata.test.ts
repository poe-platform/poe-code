import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosName, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/">veraPDF Consortium</x:xmpmeta>';
const title = "Private document title";
const pageText = "Private page content";

for (const route of ["command", "async", "sync"] as const) {
  for (const cleartext of [false, true]) for (const metadata of [false, true]) {
    it(`${route}: encrypts with cleartext-metadata=${cleartext}, metadata=${metadata}`, async () => {
      const doc = PdfDocument.create();
      doc.addPage().drawText(pageText, { x: 20, y: 30 });
      doc.setTitle(title);
      if (metadata) dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Metadata", doc.cos.allocateObject(
        cosStream(new TextEncoder().encode(xmp), { dict: cosDict({ Type: cosName("Metadata"), Subtype: cosName("XML") }) })
      ));
      const input = doc.save();
      async function run(args: string[], bytes: Uint8Array) {
        if (route !== "command") {
          const files = new Map([["in.pdf", bytes]]);
          const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          return files.get("out.pdf")!;
        }
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", bytes);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        return readFuseFile(fs, "/out.pdf");
      }
      function verify(bytes: Uint8Array, encrypted: boolean) {
        if (encrypted) assert.throws(() => PdfDocument.load(bytes), /password/i);
        const loaded = PdfDocument.load(bytes, { password: "reader" });
        assert.equal(loaded.getMetadata().title, title);
        assert.ok(loaded.extractText().includes(pageText));
        const catalog = loaded.cos.resolveDict(loaded.cos.rootRef)!;
        const stream = loaded.cos.resolve(dictGet(catalog, "Metadata"));
        if (metadata) {
          assert.equal(stream?.kind, "stream");
          if (stream?.kind === "stream") assert.equal(new TextDecoder().decode(loaded.cos.decodeStream(stream)), xmp);
        } else assert.equal(stream, undefined);
        if (!encrypted) { assert.equal(loaded.cos.encryption, undefined); return; }
        const state = loaded.cos.encryption!;
        assert.equal(state.encryptMetadata, !cleartext);
        assert.equal(state.permissions.print, false);
        assert.equal(state.permissions.copy, false);
        const dict = loaded.cos.resolveDict(loaded.cos.encryptRef)!;
        const policy = dictGet(dict, "EncryptMetadata");
        assert.equal(policy?.kind, "boolean");
        if (policy?.kind === "boolean") assert.equal(policy.value, !cleartext);
        const perms = dictGet(dict, "Perms")!;
        assert.equal(perms.kind, "string");
        if (perms.kind === "string") {
          const decipher = createDecipheriv("aes-256-ecb", state.fileKey, null);
          decipher.setAutoPadding(false);
          const plain = Buffer.concat([decipher.update(perms.bytes), decipher.final()]);
          assert.equal(plain.subarray(8, 12).toString(), cleartext ? "Fadb" : "Tadb");
        }
        assert.equal(Buffer.from(bytes).includes(xmp), metadata && cleartext);
        assert.equal(Buffer.from(bytes).includes(title), false);
        assert.equal(Buffer.from(bytes).includes(pageText), false);
      }
      const output = await run(["--encrypt", "reader", "owner", "256", ...(cleartext ? ["--cleartext-metadata"] : []),
        "--print=none", "--extract=n", "--", "in.pdf", "out.pdf"], input);
      verify(output, true);
      verify(await run(["--password=reader", "in.pdf", "out.pdf"], output), true);
      verify(await run(["--password=reader", "--decrypt", "in.pdf", "out.pdf"], output), false);
    });
  }
}
