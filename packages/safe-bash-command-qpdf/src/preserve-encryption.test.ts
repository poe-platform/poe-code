import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet, encryptCosDocument, getPdfEncryptionInfo, parseCosDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create();
document.setTitle("Confidential title");
for (let i = 0; i < 3; i++) document.addPage().drawText(`Confidential page ${i + 1}`, { x: 20, y: 40 });

// qpdf/qtest/qpdf/c-r6-in.pdf at 534fa9a3c02378ea4725d9361dde16bf3d3d3d32.
// Upstream fixture, licensed under fixtures/qpdf-LICENSE.txt; passwords user4/owner4.
const r6Input = new Uint8Array(readFileSync(new URL("./fixtures/c-r6-in.pdf", import.meta.url)));

async function run(path: string, args: string[], input: Uint8Array) {
  const files = new Map([["in.pdf", input]]);
  if (path !== "retained") {
    const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    return files;
  }
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("Unexpected stdout"); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  for (const entry of await readFuseDirectory(fs, "/")) if (new TextDecoder().decode(entry.name) !== "scratch") files.set(new TextDecoder().decode(entry.name), await readFuseFile(fs, `/${new TextDecoder().decode(entry.name)}`));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return files;
}

for (const path of ["buffered", "sync", "retained"]) {
  for (const [flags, version, extensionLevel, encrypted] of [
    [[], "1.7", 8, true],
    [["--min-version=1.4"], "1.7", 8, true],
    [["--min-version=1.7"], "1.7", 8, true],
    [["--min-version=2.0"], "2.0", undefined, true],
    [["--force-version=2.0"], "2.0", undefined, true],
    [["--force-version=1.7"], "1.7", undefined, false],
    [["--force-version=1.4"], "1.4", undefined, false],
    [["--force-version=1.4", "--min-version=2.0"], "1.4", undefined, false]
  ] as const) it(`${path}: preserves native R6 version behavior for ${flags.join(" ") || "ordinary rewrite"}`, async () => {
    const files = await run(path, ["in.pdf", "out.pdf", "--password=user4", ...flags], r6Input);
    const bytes = files.get("out.pdf")!;
    assert.equal(Buffer.from(bytes).subarray(0, 8).toString(), `%PDF-${version}`);
    for (const password of ["user4", "owner4"]) {
      const output = PdfDocument.load(bytes, { password });
      assert.equal(output.version, version);
      const catalog = output.cos.resolveDict(output.cos.rootRef)!;
      const extensions = output.cos.resolveDict(dictGet(catalog, "Extensions"));
      const adobe = output.cos.resolveDict(extensions && dictGet(extensions, "ADBE"));
      const level = adobe && dictGet(adobe, "ExtensionLevel");
      assert.equal(level?.kind === "number" ? level.value : undefined, extensionLevel);
      assert.equal(Boolean(output.cos.encryption), encrypted);
      if (encrypted) {
        assert.equal(output.cos.encryption!.revision, 6);
        assert.equal(getPdfEncryptionInfo(output.cos.encryption!).permissionsMask, -2052);
        assert.throws(() => PdfDocument.load(bytes));
        assert.throws(() => PdfDocument.load(bytes, { password: "wrong" }));
      }
      assert.equal(output.getPageCount(), 30);
      for (let i = 0; i < 30; i++) assert.equal(output.getPage(i).extractText().trim(), `Potato ${i}`);
    }
    assert.deepEqual(files.get("in.pdf"), r6Input);
  });
  it(`${path}: does not lower a PDF 2.0 encrypted input`, async () => {
    const input = encryptCosDocument(parseCosDocument(document.save()), { userPassword: "reader", ownerPassword: "owner" });
    assert.equal(PdfDocument.load(input, { password: "reader" }).version, "2.0");
    const files = await run(path, ["in.pdf", "out.pdf", "--password=reader", "--min-version=1.7"], input);
    const output = PdfDocument.load(files.get("out.pdf")!, { password: "reader" });
    assert.equal(output.version, "2.0");
    assert.equal(output.cos.encryption?.revision, 6);
  });
  for (const sourceVersion of ["1.4", "1.7", "2.0"]) {
    for (const [flags, expectedVersion] of [
      [[], sourceVersion],
      [["--min-version=1.7"], sourceVersion === "1.4" ? "1.7" : sourceVersion],
      [["--min-version=2.0"], "2.0"],
      [["--force-version=1.7"], "1.7"]
    ] as const) it(`${path}: decrypt preserves PDF ${sourceVersion} with ${flags.join(" ") || "default version"}`, async () => {
      const source = PdfDocument.create();
      source.addPage().drawText("Encrypted content", { x: 20, y: 40 });
      source.setVersion(sourceVersion);
      const input = encryptCosDocument(parseCosDocument(source.save()), {
        userPassword: "reader", ownerPassword: "owner", revision: sourceVersion === "2.0" ? 6 : 3
      });
      assert.equal(PdfDocument.load(input, { password: "reader" }).version, sourceVersion);
      const files = await run(path, ["in.pdf", "out.pdf", "--password=reader", "--decrypt", ...flags], input);
      const bytes = files.get("out.pdf")!;
      assert.equal(Buffer.from(bytes).subarray(0, 8).toString(), `%PDF-${expectedVersion}`);
      const output = PdfDocument.load(bytes);
      assert.equal(output.version, expectedVersion);
      assert.equal(output.cos.encryption, undefined);
      assert.equal(output.extractText(), source.extractText());
    });
  }
  for (const revision of [3, 6] as const) {
    for (const mode of ["copy", "rotate", "linearize", "pages", "split", "owner-only"]) {
      it(`${path}: preserves revision ${revision} encryption and permissions for ${mode}`, async () => {
        const userPassword = mode === "owner-only" ? "" : "reader";
        const input = encryptCosDocument(parseCosDocument(document.save()), {
          userPassword, ownerPassword: "owner", revision, permissions: { print: false, modify: false, copy: false }
        });
        const before = parseCosDocument(input, { password: userPassword });
        const args = ["in.pdf", "out.pdf", ...(userPassword ? [`--password=${userPassword}`] : []),
          ...(mode === "rotate" ? ["--rotate=+90:1"] : mode === "linearize" ? ["--linearize"] :
            mode === "pages" ? ["--pages", ".", "2-3", "--"] : mode === "split" ? ["--split-pages=2"] : [])];
        const files = await run(path, args, input);
        const names = mode === "split" ? ["out-1-2.pdf", "out-3-3.pdf"] : ["out.pdf"];
        for (const [index, name] of names.entries()) {
          const bytes = files.get(name);
          assert.ok(bytes, name);
          assert.throws(() => PdfDocument.load(bytes, { password: "wrong" }));
          if (userPassword) assert.throws(() => PdfDocument.load(bytes));
          for (const password of [userPassword, "owner"]) {
            const output = PdfDocument.load(bytes, { password });
            assert.equal(output.cos.encryption?.revision, revision);
            assert.deepEqual(output.cos.encryption?.permissions, before.encryption!.permissions);
            assert.equal(getPdfEncryptionInfo(output.cos.encryption!).permissionsMask, getPdfEncryptionInfo(before.encryption!).permissionsMask);
            assert.equal(output.getMetadata().title, "Confidential title");
            assert.equal(output.getPageCount(), mode === "pages" ? 2 : mode === "split" ? index === 0 ? 2 : 1 : 3);
            assert.match(output.getPage(0).extractText(), /Confidential page/);
            if (mode === "rotate") assert.equal(output.getPage(0).getRotation(), 90);
          }
        }
        assert.deepEqual(files.get("in.pdf"), input);
      });
    }
  }
  for (const mode of ["decrypt", "reencrypt"]) it(`${path}: explicit ${mode} overrides input encryption`, async () => {
    const input = encryptCosDocument(parseCosDocument(document.save()), { userPassword: "reader", ownerPassword: "owner" });
    const files = await run(path, ["in.pdf", "out.pdf", "--password=reader", ...(mode === "decrypt" ? ["--decrypt"] : ["--encrypt", "new-reader", "new-owner", "256", "--"])], input);
    const bytes = files.get("out.pdf")!;
    const output = PdfDocument.load(bytes, mode === "decrypt" ? {} : { password: "new-reader" });
    assert.equal(Boolean(output.cos.encryption), mode !== "decrypt");
    assert.match(output.extractText(), /Confidential page/);
    if (mode === "reencrypt") assert.throws(() => PdfDocument.load(bytes, { password: "reader" }));
  });
}
