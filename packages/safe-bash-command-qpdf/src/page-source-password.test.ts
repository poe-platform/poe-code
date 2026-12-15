import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const a = new Uint8Array(readFileSync(new URL("./fixtures/omitted-ranges/a.pdf", import.meta.url)));
const b = new Uint8Array(readFileSync(new URL("./fixtures/omitted-ranges/b.pdf", import.meta.url)));
const sources = new Map([
  ["a.pdf", a], ["b.pdf", b],
  ["locked-a.pdf", PdfDocument.load(a).save({ encrypt: { userPassword: "alpha", ownerPassword: "owner-a" } })],
  ["locked-b.pdf", PdfDocument.load(b).save({ encrypt: { userPassword: "bravo", ownerPassword: "owner-b" } })]
]);
const keep = new TextEncoder().encode("KEEP");

function pages(bytes: Uint8Array) {
  return PdfDocument.load(bytes).getPages().map(page => ({
    text: page.extractText().trim(), box: page.getMediaBox(),
    rotation: page.getRotation(), content: page.getRawContentStream()
  }));
}

const expected = [pages(a)[0], pages(b)[1]];
const cases = [
  // Original QPDF 12.4.3 selects A1,B2 for both unencrypted option orders.
  { specs: ". 1 --password=unused b.pdf 2" },
  { specs: ". --password=unused 1 b.pdf --password=unused 2" },
  { specs: "locked-a.pdf 1 --password=alpha locked-b.pdf 2 --password=bravo" },
  { specs: "locked-a.pdf --password=alpha 1 locked-b.pdf 2 --password=bravo" },
  { specs: "locked-a.pdf 1 --password=alpha locked-b.pdf --password=bravo 2" },
  { specs: "locked-a.pdf --password=alpha 1 locked-b.pdf --password=bravo 2" },
  { specs: "--file=locked-a.pdf --range=1 --password=alpha --file=locked-b.pdf --range=2 --password=bravo" },
  { specs: "locked-a.pdf 1 --password=wrong locked-b.pdf 2 --password=bravo", error: "locked-a.pdf: invalid password" },
  { specs: "locked-a.pdf 1 --password=alpha locked-b.pdf 2 --password=wrong", error: "locked-b.pdf: invalid password" },
  { specs: ". 1 --password=bravo locked-b.pdf 2", error: "locked-b.pdf: invalid password" },
  { specs: "locked-a.pdf 1 --password= locked-b.pdf 2 --password=bravo", error: "locked-a.pdf: invalid password" },
  { specs: ". 1 --password=unused b.pdf 99 --password=unused", error: "number 99 out of range" }
];

for (const route of ["retained", "buffered", "sync"] as const) {
  // All routes share the parser; wrappers need only a success and a failure.
  for (const { specs, error } of route === "retained" ? cases : [cases[0]!, cases[8]!]) {
    it(`${route} page-source passwords: ${specs}`, async () => {
      const files = new Map<string, Uint8Array>([...sources].map(([name, bytes]) => [name, bytes.slice()]));
      files.set("out.pdf", keep.slice());
      const args = ["a.pdf", "--pages", ...specs.split(" "), "--", "out.pdf"];
      let result;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
          const before = await readFuseDirectory(fs, "/");
          const errors: Uint8Array[] = [];
          const status = await createQpdfCommand().execute({
            command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() { assert.fail("unexpected stdout"); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          result = { ...status, stderr: Buffer.concat(errors).toString() };
          for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
          assert.deepEqual(await readFuseDirectory(fs, "/"), before);
        } finally { await fs.destroy(); }
      } else {
        result = route === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files);
        assert.equal(result.stdout, "");
      }
      for (const [name, bytes] of sources) assert.deepEqual(files.get(name), bytes);
      assert.equal(result.exitCode, error ? 2 : 0, result.stderr);
      if (error) {
        assert.ok(result.stderr.includes(error), result.stderr);
        assert.deepEqual(files.get("out.pdf"), keep);
      } else {
        assert.equal(result.stderr, "");
        assert.deepEqual(pages(files.get("out.pdf")!), expected);
      }
    });
  }
}
