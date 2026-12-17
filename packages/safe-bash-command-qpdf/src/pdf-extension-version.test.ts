import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosName, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf 11.9.1 manual: --min-version and --force-version accept
// major.minor[.extension-level]; R6 encryption requires 1.7.8 or newer.
for (const path of ["buffered", "retained"]) for (const [version, level, flags, expectedVersion, expectedLevel, encrypted] of [
  ["1.4", 0, ["--min-version=1.7.8"], "1.7", 8, false],
  ["1.4", 0, ["--force-version=1.7.8"], "1.7", 8, false],
  ["1.7", 12, ["--min-version=1.7.8"], "1.7", 12, false],
  ["1.7", 8, ["--min-version=1.7.12"], "1.7", 12, false],
  ["1.7", 12, ["--force-version=1.7.8"], "1.7", 8, false],
  ["1.7", 8, ["--force-version=1.7.0"], "1.7", 0, false],
  ["2.0", 0, ["--min-version=1.7.8"], "2.0", 0, false],
  ["1.7", 8, ["--min-version=2.0"], "2.0", 0, false],
  ["1.4", 0, ["--min-version=1.7.8", "--force-version=1.6"], "1.6", 0, false],
  ["1.4", 0, ["--force-version=1.7.8", "--object-streams=generate"], "1.7", 8, false],
  ["1.4", 0, ["--min-version=1.7.8", "--pages", ".", "1", "--"], "1.7", 8, false],
  ["1.4", 0, ["--force-version=1.7.8", "--split-pages"], "1.7", 8, false],
  ["1.4", 0, ["--force-version=1.7.8", "--linearize"], "1.7", 8, false],
  ["1.4", 0, ["--force-version=1.7.8", "--encrypt", "reader", "owner", "256", "--"], "1.7", 8, true],
  ["1.4", 0, ["--min-version=1.7.8", "--encrypt", "reader", "owner", "256", "--"], "1.7", 8, true],
  ["1.4", 0, ["--force-version=1.7.7", "--encrypt", "reader", "owner", "256", "--"], "1.7", 7, false],
] as const) it(`${path}: PDF ${version}.${level} with ${flags.join(" ")}`, async () => {
  const doc = PdfDocument.create(); doc.setVersion(version); doc.addPage().drawText("Preserved text", { x: 20, y: 30 });
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const vendor = cosDict({ BaseVersion: cosName("1.4"), ExtensionLevel: cosNumber(1) });
  dictSet(catalog, "Extensions", cosDict({ OTHER: vendor, ...(level ? { ADBE: cosDict({ BaseVersion: cosName(version), ExtensionLevel: cosNumber(level) }) } : {}) }));
  const input = doc.save(), files = new Map<string, Uint8Array>([["in.pdf", input]]);
  const args = ["in.pdf", ...flags, "out.pdf"], name = flags.some(flag => flag === "--split-pages") ? "out-1.pdf" : "out.pdf";
  if (path === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString()); assert.equal(Buffer.concat(errors).toString(), "");
    files.set(name, await readFuseFile(fs, `/${name}`));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const result = await runQpdfCli(args, files);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  }
  const output = files.get(name)!;
  assert.equal(Buffer.from(output.subarray(0, 9)).toString(), `%PDF-${expectedVersion}\n`);
  const saved = PdfDocument.load(output, { password: "reader" });
  assert.equal(saved.getPageCount(), 1); assert.ok(saved.extractText().includes("Preserved text"));
  const extensions = saved.cos.resolveDict(dictGet(saved.cos.resolveDict(saved.cos.rootRef)!, "Extensions"));
  const adobe = saved.cos.resolveDict(extensions && dictGet(extensions, "ADBE"));
  const extensionLevel = adobe && dictGet(adobe, "ExtensionLevel"), baseVersion = adobe && dictGet(adobe, "BaseVersion");
  assert.equal(extensionLevel?.kind === "number" ? extensionLevel.value : 0, expectedLevel);
  if (expectedLevel) assert.equal(baseVersion?.kind === "name" ? baseVersion.decoded : undefined, expectedVersion);
  if (name === "out.pdf") assert.ok(extensions && dictGet(extensions, "OTHER"), "preserve other extension vendors");
  const check = await runQpdfCli(["--password=reader", "--check", name], files);
  assert.equal(check.exitCode, 0, check.stderr);
  assert.ok(check.stdout.includes(`PDF Version: ${expectedVersion}${expectedLevel ? ` extension level ${expectedLevel}` : ""}\n`), check.stdout);
  assert.equal(Boolean(saved.cos.encryption), encrypted);
  if (encrypted) assert.equal((await runQpdfCli(["--check", name], files)).exitCode, 2);
  assert.deepEqual(files.get("in.pdf"), input);
});

it("sync: accepts an extension level on empty output", () => {
  const files = new Map<string, Uint8Array>();
  assert.deepEqual(runQpdfCliSync(["--empty", "--min-version=1.7.8", "out.pdf"], files), { exitCode: 0, stdout: "", stderr: "" });
  assert.ok(runQpdfCliSync(["out.pdf", "--check"], files).stdout.includes("PDF Version: 1.7 extension level 8"));
});
