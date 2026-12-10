import { mkdirFusePath, readFuseDirectory, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/encryption-reports.json", import.meta.url), "utf8")) as { cases: { name: string; pdf: string }[] };
const input = Buffer.from(fixtures.cases.find(item => item.name === "r6")!.pdf, "base64");
for (const text of ["reader\nignored", "reader\r\nignored", "reader", "wrong\nreader", "", undefined]) {
  for (const path of text === undefined ? ["sync", "async", "shell"] : ["sync", "async", "shell", "stdin"]) it(`reads password file first line (${path}, ${JSON.stringify(text)})`, async () => {
    const args = ["--password=wrong", `--password-file=${path === "stdin" ? "-" : "pw.txt"}`, "--show-npages", "in.pdf"];
    const files = new Map<string, Uint8Array>([["in.pdf", input]]);
    if (text !== undefined) files.set("pw.txt", new TextEncoder().encode(text));
    let result;
    if (path === "shell" || path === "stdin") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/work/${name}`, bytes);
      const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const status = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/work", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () { if (path === "stdin") yield new TextEncoder().encode(text); })(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    const valid = text?.startsWith("reader");
    assert.equal(result.exitCode, valid ? 0 : 2, result.stderr);
    assert.equal(result.stdout, valid ? "1\n" : "");
    assert.equal(result.stderr, valid ? "" : text === undefined ? "qpdf: cannot open pw.txt\n" : "qpdf: in.pdf: invalid password\n");
  });
}

for (const mode of ["limit", "cancel", "precedence"]) it(`preserves password file ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/pw", new TextEncoder().encode("reader\n"));
  const controller = new AbortController();
  const carrier = createCommandArguments(["--password-file=pw", ...(mode === "precedence" ? ["--password=reader"] : []), "--show-npages", "in.pdf"]);
  if (mode === "precedence") await removeFusePath(fs, "/pw");
  if (mode === "cancel") controller.abort(new Error("cancel password read"));
  const run = async () => createQpdfCommand({ limits: mode === "limit" ? { maxInputBytes: 6 } : {} }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
  if (mode === "precedence") assert.equal((await run()).exitCode, 0);
  else await assert.rejects(run, mode === "limit" ? /Input byte limit exceeded/ : /cancel password read/);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
