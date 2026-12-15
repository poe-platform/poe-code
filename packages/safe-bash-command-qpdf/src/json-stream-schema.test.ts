import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create();
const page = document.addPage();
page.drawText("Original", { x: 20, y: 30 });
document.setTitle("Original");
const contents = dictGet(page.dict, "Contents");
assert.ok(contents?.kind === "ref");
const input = document.save();
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const cases = [
  ...[123, null, false, [], {}].flatMap(value => [
    { stream: { data: value }, error: '"stream.data" must be a string' },
    { stream: { datafile: value }, error: '"stream.datafile" must be a string' }
  ]),
  { stream: { data: "", datafile: "data" }, error: 'exactly one of "data" or "datafile"' },
  { stream: {}, error: 'new "stream" must have exactly one of "data" or "datafile"' }
];
for (const route of ["retained", "sync"]) for (const mode of ["import", "update"]) for (const destination of ["existing", "absent"]) {
  for (const [index, { stream, error }] of cases.entries()) it(`${route} ${mode} ${destination}: rejects stream schema ${index} atomically`, async () => {
    const patch = encode({ objects: {
      "obj:90 0 R": { value: { "/Type": "/Catalog", "/Pages": "91 0 R" } },
      "obj:91 0 R": { value: { "/Type": "/Pages", "/Count": 0, "/Kids": [] } },
      [`obj:${document.cos.infoRef!.objectNumber} 0 R`]: { value: { "/Title": "u:UPDATED Ω" } },
      [`obj:${index === cases.length - 1 ? 99 : contents.objectNumber} 0 R`]: { stream }
    } });
    const files = new Map([["in.pdf", input], ["in.json", patch], ["out.pdf", new TextEncoder().encode("KEEP")]]);
    if (destination === "absent") files.delete("out.pdf");
    const beforeFiles = new Map(files);
    const args = mode === "import" ? ["--json-input", "in.json", "out.pdf"] : ["in.pdf", "--update-from-json=in.json", "out.pdf"];
    if (route === "sync") {
      const result = runQpdfCliSync(args, files);
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes(error), result.stderr);
      assert.deepEqual(files, beforeFiles);
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const before = await readFuseDirectory(fs, "/");
        let stderr = "";
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("unexpected output"); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(result.exitCode, 2);
        assert.ok(stderr.includes(error), stderr);
        for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
        assert.deepEqual(await readFuseDirectory(fs, "/"), before);
      } finally { await fs.destroy(); }
    }
  });
}
