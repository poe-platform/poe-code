import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Two-page audit fixture with rotated content, typed Unicode metadata and a binary
// attachment. The locked variant was encrypted by original QPDF 12.4.2 (reader/owner).
const plain = new Uint8Array(readFileSync(new URL("./fixtures/encryption-order-plain.pdf", import.meta.url)));
const locked = new Uint8Array(readFileSync(new URL("./fixtures/encryption-order-locked.pdf", import.meta.url)));
const keep = new TextEncoder().encode("KEEP");
const encrypt = ["--encrypt", "new-reader", "new-owner", "256", "--"];

async function run(route: string, args: string[], files: Map<string, Uint8Array>) {
  if (route === "sync") return runQpdfCliSync(args, files);
  if (route === "buffered") return runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
    for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    return { ...result, stderr: Buffer.concat(errors).toString() };
  } finally { await fs.destroy(); }
}

for (const route of ["retained", "buffered", "sync"]) {
  for (const [name, input] of [["plain", plain], ["locked", locked]] as const) {
    for (const last of ["encrypt", "decrypt"]) it(`${route}: ${last} last wins for ${name} input`, async () => {
      const flags = last === "encrypt" ? ["--decrypt", ...encrypt] : [...encrypt, "--decrypt"];
      const files = new Map([["in.pdf", input], ["out.pdf", keep]]);
      const result = await run(route, ["in.pdf", "--password=reader", ...flags, "out.pdf"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(files.get("in.pdf"), input);
      const bytes = files.get("out.pdf")!;
      const expected = PdfDocument.load(plain);
      for (const password of last === "encrypt" ? ["new-reader", "new-owner"] : [""]) {
        const output = PdfDocument.load(bytes, { password });
        assert.equal(output.cos.encryption?.revision, last === "encrypt" ? 6 : undefined);
        assert.equal(output.pageCount, expected.pageCount);
        for (let i = 0; i < expected.pageCount; i++) {
          assert.deepEqual(output.getPage(i).getRawContentStream(), expected.getPage(i).getRawContentStream());
          assert.deepEqual(output.getPage(i).getMediaBox(), expected.getPage(i).getMediaBox());
          assert.equal(output.getPage(i).getRotation(), expected.getPage(i).getRotation());
        }
        for (const key of ["Title", "Author", "Custom", "CustomNumber", "CustomBool"]) {
          const actual = dictGet(output.cos.resolveDict(output.cos.infoRef)!, key);
          const original = dictGet(expected.cos.resolveDict(expected.cos.infoRef)!, key);
          assert.equal(actual?.kind, original?.kind);
          if (actual?.kind === "string" && original?.kind === "string") assert.deepEqual(actual.bytes, original.bytes);
          else if (actual?.kind === "number" && original?.kind === "number") assert.equal(actual.value, original.value);
          else if (actual?.kind === "boolean" && original?.kind === "boolean") assert.equal(actual.value, original.value);
          else assert.fail(`Unexpected metadata type for ${key}`);
        }
        const attachment = runQpdfCliSync(["out.pdf", `--password=${password}`, "--show-attachment=sample.bin"], files);
        const original = runQpdfCliSync(["in.pdf", "--show-attachment=sample.bin"], new Map([["in.pdf", plain]]));
        assert.equal(attachment.exitCode, 0, attachment.stderr);
        assert.equal(attachment.stdout, original.stdout);
        assert.equal(attachment.stdout.length, 119);
      }
      if (last === "encrypt") for (const password of ["", "reader", "owner", "wrong"]) {
        assert.throws(() => PdfDocument.load(bytes, { password }), /password/i);
      }
    });
  }
  for (const last of ["encrypt", "decrypt"]) for (const source of ["primary", "secondary"]) {
    it(`${route}: ${last} last preserves destination on wrong ${source} password`, async () => {
      const flags = last === "encrypt" ? ["--decrypt", ...encrypt] : [...encrypt, "--decrypt"];
      const files = new Map([["in.pdf", source === "primary" ? locked : plain], ["locked.pdf", locked], ["out.pdf", keep]]);
      const args = source === "primary" ? ["--password=wrong"] : ["--pages", ".", "1", "locked.pdf", "--password=wrong", "1", "--"];
      const result = await run(route, ["in.pdf", ...args, ...flags, "out.pdf"], files);
      assert.equal(result.exitCode, 2, result.stderr);
      assert.match(result.stderr, /password/i);
      assert.deepEqual(files.get("out.pdf"), keep);
      assert.deepEqual(files.get("in.pdf"), source === "primary" ? locked : plain);
      assert.deepEqual(files.get("locked.pdf"), locked);
    });
  }
}
