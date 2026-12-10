import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const name of ["empty_protected", "issue17069"]) for (const password of [undefined, "", "wrong"]) {
  it(`recognizes empty user passwords in ${name} with password ${JSON.stringify(password)}`, async () => {
    const input = readFileSync(new URL(`../../pdf-ast/src/fixtures/pdfjs-${name}.pdf`, import.meta.url));
    const args = ["--requires-password", ...(password === undefined ? [] : [`--password=${password}`]), "/in.pdf"];
    const expected = { exitCode: password === "wrong" ? 0 : 3, stdout: "", stderr: "" };
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } });
    assert.equal(result.exitCode, expected.exitCode);
    assert.equal(Buffer.concat(stdout).toString(), expected.stdout);
    assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
    assert.ok(input.equals(await readFuseFile(fs, "/in.pdf")));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    for (const run of [runQpdfCli, runQpdfCliSync]) {
      assert.deepEqual(await run(args, new Map([["/in.pdf", input]])), expected);
    }
  });
}

for (const mode of ["plain", "encrypted", "malformed", "boundary", "repaired"]) for (const password of [undefined, "reader", "wrong"]) for (const flag of ["--is-encrypted", "--requires-password"]) {
  it(`streams ${flag} for ${mode} input with password ${password}`, async () => {
    const doc = PdfDocument.create(); doc.addPage().drawText("Predicate", { x: 10, y: 20 });
    let input = doc.save(mode === "encrypted" || mode === "repaired" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
    if (mode === "malformed") input = new TextEncoder().encode("not a PDF /Encrypt");
    if (mode === "boundary") { input = new Uint8Array(131072).fill(32); input.set(new TextEncoder().encode("/Encrypt"), 65533); }
    if (mode === "repaired") { const end = Buffer.from(input).lastIndexOf("startxref"); input = new Uint8Array(Buffer.concat([input.subarray(0, end), Buffer.from("startxref\n0\n%%EOF\n")])); }
    const args = [flag, ...(password === undefined ? [] : [`--password=${password}`]), "in.pdf"], expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const guarded = new Proxy(fs, { get(_target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
    } });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes); } } });
    assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stdout).toString(), expected.stdout); assert.equal(Buffer.concat(stderr).toString(), expected.stderr); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

for (const mode of ["cancel", "read-failure", "budget"]) it(`releases predicate input after ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(), reason = new Error("injected predicate failure");
  let closed = 0, reads = 0;
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { reads++; assert.ok(args[3] <= 65536); if(mode === "cancel") controller.abort(reason); if(mode === "read-failure") throw reason; return fs.read(...args); };if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed++; await fs.release(...args); };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(["--is-encrypted", "-"]);
  await assert.rejects(async () => createQpdfCommand({ limits: mode === "budget" ? { maxInputBytes: 1 } : {} }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* () { const chunk = new Uint8Array(65536).fill(32); yield chunk; yield chunk; })(),
    stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } } }),
  error => mode === "budget" ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === reason);
  assert.equal(reads, mode === "budget" ? 0 : 1); assert.equal(closed, 1);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
