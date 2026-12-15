import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const oldBackup = new TextEncoder().encode("OLD BACKUP BYTES");
const notice = "qpdf: there are warnings; original file kept in input.pdf.~qpdf-orig\n";

for (const route of ["command", "async", "sync"]) {
  for (const fixture of ["clean", "short-length", "wrong-xref"]) {
    for (const flags of [[], ["--warning-exit-0"], ["--no-warn"], ["--warning-exit-0", "--no-warn"], ["--rotate=+90:99"]]) {
      // Sync and async buffered entrypoints share the implementation.
      if (route === "sync" && (fixture !== "short-length" || (flags.length && flags[0] !== "--rotate=+90:99"))) continue;
      for (const seeded of [false, true]) it(`preserves ${fixture} original via ${route}, flags=${flags.join(" ")}, backup=${seeded}`, async t => {
        const input = new Uint8Array(readFileSync(new URL(`./fixtures/replace-input/${fixture}.pdf`, import.meta.url)));
        const files = new Map<string, Uint8Array>([["input.pdf", input]]);
        if (seeded) files.set("input.pdf.~qpdf-orig", oldBackup);
        const args = ["input.pdf", "--replace-input", ...flags];
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        let result;
        if (route === "command") {
          await mkdirFusePath(fs, "/scratch");
          for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
          const stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
          const executed = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
            stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
          result = { ...executed, stderr: Buffer.concat(stderr).toString() };
          files.set("input.pdf", await readFuseFile(fs, "/input.pdf"));
          const names = (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name));
          if (names.includes("input.pdf.~qpdf-orig")) files.set("input.pdf.~qpdf-orig", await readFuseFile(fs, "/input.pdf.~qpdf-orig"));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        const invalid = flags.includes("--rotate=+90:99"), warned = fixture !== "clean";
        assert.equal(result.exitCode, invalid ? 2 : warned && !flags.includes("--warning-exit-0") ? 3 : 0, result.stderr);
        assert.deepEqual(files.get("input.pdf.~qpdf-orig"), warned && !invalid ? input : seeded ? oldBackup : undefined);
        if (invalid) {
          assert.deepEqual(files.get("input.pdf"), input);
          assert.ok(!result.stderr.includes(notice));
        } else {
          const rewritten = files.get("input.pdf")!;
          const document = PdfDocument.load(rewritten);
          assert.equal(document.pageCount, 2);
          assert.ok(document.extractText().includes("SECOND PAGE INTACT"));
          assert.equal((await runQpdfCli(["--check", "input.pdf"], files)).exitCode, 0);
          // QPDF 12.4.3 announces the backup even with --no-warn.
          assert.equal(result.stderr.includes(notice), warned);
          if (flags.includes("--no-warn")) assert.equal(result.stderr, warned ? notice : "");
        }
      });
    }
  }
}

for (const failure of ["output-limit", "publication", "backup-directory"]) it(`keeps input and backup after ${failure} failure`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/replace-input/short-length.pdf", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  if (failure === "backup-directory") await mkdirFusePath(fs, "/input.pdf.~qpdf-orig");
  else await writeFuseFile(fs, "/input.pdf.~qpdf-orig", oldBackup);
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "publish" && failure === "publication") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      const [parent, name, source, options] = args;
      async function* fail() { for await (const chunk of source) { yield chunk; throw new Error("publication failed"); } }
      return fs.publish!(parent, name, fail(), options);
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const stderr: Uint8Array[] = [], carrier = createCommandArguments(["input.pdf", "--replace-input"]);
  const run = async () => createQpdfCommand({ limits: failure === "output-limit" ? { maxOutputBytes: 1 } : {} }).execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  if (failure === "backup-directory") assert.equal((await run()).exitCode, 2);
  else await assert.rejects(run, failure === "publication" ? /publication failed/ : /limit/i);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  if (failure === "backup-directory") assert.deepEqual(await readFuseDirectory(fs, "/input.pdf.~qpdf-orig"), []);
  else assert.deepEqual(await readFuseFile(fs, "/input.pdf.~qpdf-orig"), oldBackup);
  assert.ok(!Buffer.concat(stderr).toString().includes(notice));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
