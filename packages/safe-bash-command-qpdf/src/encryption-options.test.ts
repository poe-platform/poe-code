import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

async function retained(args: string[], files: Map<string, Uint8Array>) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
  const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  if (result.exitCode === 0 && args.includes("out.pdf")) files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const run of [runQpdfCli, runQpdfCliSync, retained]) {
  it(`${run.name}: copies authenticated encryption and reports the file key`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const encrypted = doc.save({ encrypt: { revision: 3, userPassword: "reader", ownerPassword: "owner", permissions: { copy: false } } });
    const key = PdfDocument.load(encrypted, { password: "reader" }).cos.encryption!.fileKey;
    const files = new Map([["in.pdf", doc.save()], ["source.pdf", encrypted]]);
    const result = await run(["in.pdf", "out.pdf", "--copy-encryption=source.pdf", "--encryption-file-password=reader"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = PdfDocument.load(files.get("out.pdf")!, { password: "owner" });
    assert.equal(output.cos.encryption?.revision, 3);
    assert.equal(output.cos.encryption?.permissions.copy, false);
    assert.deepEqual(output.cos.encryption?.fileKey, key);
    const report = await run(["out.pdf", "--password=reader", "--show-encryption", "--show-encryption-key"], files);
    assert.equal(report.exitCode, 0, report.stderr);
    assert.ok(report.stdout.includes(`Encryption key = ${Buffer.from(key).toString("hex")}\n`), report.stdout);
    const check = await run(["out.pdf", "--password=reader", "--check", "--show-encryption-key"], files);
    assert.equal(check.exitCode, 0, check.stderr);
    assert.ok(check.stdout.includes(`Encryption key = ${Buffer.from(key).toString("hex")}\n`));
    const json = await run(["out.pdf", "--password=reader", "--json", "--json-key=encrypt", "--show-encryption-key"], files);
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).encrypt.parameters.key, Buffer.from(key).toString("hex"));
    const ordinary = await run(["out.pdf", "--password=reader", "--show-encryption"], files);
    assert.ok(!ordinary.stdout.includes("Encryption key ="));
    const decrypted = await run(["source.pdf", "out.pdf", "--decrypt", "--password-is-hex-key", `--password=${Buffer.from(key).toString("hex")}`], files);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.equal(PdfDocument.load(files.get("out.pdf")!).cos.encryption, undefined);
    for (const collate of [[], ["--collate"]]) {
      const selected = await run(["source.pdf", "out.pdf", "--decrypt", ...collate, "--password-is-hex-key", `--password=${Buffer.from(key).toString("hex")}`, "--pages", "in.pdf", "1", ".", "1", "--"], files);
      assert.equal(selected.exitCode, 0, selected.stderr);
      assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), 2);
    }
  });

  for (const bits of ["40", "128", "256"]) it(`${run.name}: encrypts ${bits}-bit passwords supplied as hex bytes`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const files = new Map([["in.pdf", doc.save()]]);
    const result = await run(["in.pdf", "out.pdf", "--password-mode=hex-bytes", "--allow-weak-crypto", "--encrypt", "726561646572", "6f776e6572", bits, "--"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(PdfDocument.load(files.get("out.pdf")!, { password: "reader" }).getPageCount(), 1);
    const read = await run(["out.pdf", "--password-mode=hex-bytes", "--password=726561646572", "--show-npages"], files);
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, "1\n");
  });

  for (const mode of ["auto", "unicode", "bytes", "hex-bytes"]) it(`${run.name}: preserves ${mode} password encoding`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const files = new Map([["in.pdf", doc.save()]]);
    const value = mode === "hex-bytes" ? "a0" : "€";
    const result = await run(["in.pdf", "out.pdf", `--password-mode=${mode}`, "--allow-weak-crypto", "--encrypt", value, value, "128", "--"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const password = mode === "bytes" ? new TextEncoder().encode("€") : new Uint8Array([0xa0]);
    assert.equal(PdfDocument.load(files.get("out.pdf")!, { password }).getPageCount(), 1);
  });

  for (const args of [["--password-mode=hex-bytes", "--encrypt", "x0", "00", "256", "--"], ["--encrypt", "reader", "owner", "40", "--"], ["--encrypt", "reader", "owner", "128", "--"]]) it(`${run.name}: rejects invalid encryption before replacing output (${args.join(" ")})`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const original = new TextEncoder().encode("original");
    const files = new Map([["in.pdf", doc.save()], ["out.pdf", original]]);
    const result = await run(["in.pdf", "out.pdf", ...args], files);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.deepEqual(files.get("out.pdf"), original);
  });

  it(`${run.name}: copying an unencrypted source removes encryption`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const files = new Map([["in.pdf", doc.save({ encrypt: { userPassword: "reader" } })], ["plain.pdf", doc.save()]]);
    const result = await run(["in.pdf", "out.pdf", "--password=reader", "--copy-encryption=plain.pdf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(PdfDocument.load(files.get("out.pdf")!).cos.encryption, undefined);
  });

  it(`${run.name}: rejects unauthenticated copying without changing output`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const original = new TextEncoder().encode("original");
    const files = new Map([["in.pdf", doc.save()], ["source.pdf", doc.save({ encrypt: { userPassword: "reader" } })], ["out.pdf", original]]);
    const result = await run(["in.pdf", "out.pdf", "--copy-encryption=source.pdf", "--encryption-file-password=wrong"], files);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("invalid password"), result.stderr);
    assert.deepEqual(files.get("out.pdf"), original);
  });
}

it("honors 128-bit accessibility restrictions", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const files = new Map([["in.pdf", doc.save()]]);
  const result = await runQpdfCli(["in.pdf", "out.pdf", "--allow-weak-crypto", "--encrypt", "reader", "owner", "128", "--accessibility=n", "--extract=n", "--print=low", "--"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const permissions = PdfDocument.load(files.get("out.pdf")!, { password: "reader" }).cos.encryption!.permissions;
  assert.equal(permissions.extractAccessibility, false);
  assert.equal(permissions.copy, false);
  assert.equal(permissions.print, true);
  assert.equal(permissions.printHighRes, false);
});
