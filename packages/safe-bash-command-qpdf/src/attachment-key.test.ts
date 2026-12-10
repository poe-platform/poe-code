import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["sync", "async", "command"]) for (const encrypted of [false, true]) {
  for (const key of ["auto-1", "auto-3", "auto-Two", "auto-2", "missing"]) {
    it(`extracts only exact attachment keys: ${route}, encrypted=${encrypted}, key=${key}`, async () => {
      const doc = PdfDocument.create(); doc.addPage();
      const binary = Uint8Array.from([0, 255, 128, 13, 10, 195, 169, 65, 0, 254, 127, 66]);
      const payloads = [new TextEncoder().encode("attachment 2"), binary, new TextEncoder().encode("attachment 2")];
      const keys = ["auto-1", "auto-3", "auto-Two"];
      const names = ["auto-3", "auto-2", "auto-2"];
      const entries = keys.flatMap((name, index) => {
        const stream = doc.cos.allocateObject(cosStream(payloads[index]!));
        const filename = cosString(names[index]!);
        const spec = doc.cos.allocateObject(cosDict({ F: filename, UF: filename, EF: cosDict({ F: stream, UF: stream }) }));
        return [cosString(name), spec];
      });
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray(entries) }) }));
      const input = doc.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
      const original = input.slice(), previous = Uint8Array.from([9, 8, 7]);
      const args = ["/in.pdf", "/out.pdf", ...(encrypted ? ["--password=reader"] : []), `--show-attachment=${key}`];
      const files = new Map([["/in.pdf", input], ["/out.pdf", previous]]);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", previous);
      let result;
      if (route === "command") {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { exitCode: execution.exitCode, stdout: "", stdoutBytes: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
      } else result = route === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files);
      const expected = payloads[keys.indexOf(key)];
      assert.equal(result.exitCode, expected ? 0 : 2);
      assert.equal(result.stderr, expected ? "" : `qpdf: attachment ${key} not found\n`);
      assert.deepEqual(new Uint8Array(result.stdoutBytes ?? new TextEncoder().encode(result.stdout)), expected ?? new Uint8Array());
      assert.deepEqual(input, original);
      assert.deepEqual(files.get("/in.pdf"), original);
      assert.deepEqual(files.get("/out.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), original);
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previous);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
