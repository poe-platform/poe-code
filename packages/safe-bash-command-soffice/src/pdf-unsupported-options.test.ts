import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {runSofficeCliSync, runSofficeFileCli} from "./index.js";

it("rejects unimplemented PDF properties before touching source or output", async () => {
  const input = new TextEncoder().encode("source"), saved = new TextEncoder().encode("existing output");
  for (const property of ["UnknownPdfProperty", "RestrictPermissions", "WatermarkColour"]) {
    const files = new Map([["/input.txt", input], ["/input.pdf", saved]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({[property]: {type: "boolean", value: true}})}`, "/input.txt"];
    let stderr = "";
    try {
      const sync = runSofficeCliSync(args, files);
      const retained = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      for (const result of [sync, retained]) assert.equal(result.exitCode, 1);
      assert.ok(sync.stderr.includes(`Unsupported PDF filter property: ${property}`));
      assert.ok(stderr.includes(`Unsupported PDF filter property: ${property}`));
      assert.deepEqual(files.get("/input.pdf"), saved);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
      assert.deepEqual(files.get("/input.txt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.txt"), input);
    } finally {await fs.destroy();}
  }
});
