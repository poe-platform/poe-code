import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, PdfDocument, serializeCosDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli } from "./index.js";

for (const layout of [["--set-page-labels", "1:r/2/前", "3://Appendix", "--"], ["--linearize", "--set-page-labels", "1:A/2/end", "--"], ["--object-streams=generate", "--set-page-labels", "1:", "--"], ["--qdf"], ["--qdf", "--linearize"], ["--normalize-content=y"], ["--stream-data=uncompress"], ["--compress-streams=y"], ["--object-streams=generate", "--qdf"], ["--object-streams=generate", "--qdf", "--normalize-content=n"], ["--linearize"], ["--object-streams=generate"], ["--linearize", "--object-streams=generate"]]) for (const mode of ["ordinary", "existing", "encrypted", "decrypt", "empty", "stdout", "replace", "selection", "split", "rotations", "removals", "inline", "identifier", "split-selection"]) it(`writes ${mode} (${layout.join(" ")}) through retained input and output`, async () => {
  const doc = PdfDocument.create(); doc.setTitle("Linearized output");
  for (let i = 0; i < 3; i++) doc.addPage().drawText(`Page ${i}`, { x: 20, y: 30 });
  const encrypted = mode === "encrypted" || mode === "decrypt";
  let input = doc.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : { linearize: mode === "existing" });
  if (mode === "inline" || mode === "identifier") {
    if (mode === "inline") {
      const root = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Pages"))!;
      dictSet(root, "Kids", cosArray([cosDict({ Type: cosName("Page"), MediaBox: cosArray([0, 0, 100, 200].map(value => cosNumber(value))) })]));
      dictSet(root, "Count", cosNumber(1));
    }
    input = serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef, infoRef: doc.cos.infoRef, idArray: cosArray([cosString("first"), cosString("second")]) });
  }
  const destination = mode === "stdout" ? "-" : mode === "replace" ? "in.pdf" : "out.pdf";
  const args = [...layout, ...(mode === "empty" ? ["--empty"] : ["in.pdf"]), ...(mode === "replace" ? ["--replace-input"] : [destination])];
  if (encrypted) args.push("--password=reader");
  if (mode === "decrypt") args.push("--decrypt");
  if ((mode === "selection" || mode === "split-selection")) args.push("--pages", ".", "3,1,2", "--");
  if ((mode === "split" || mode === "split-selection")) args.push("--split-pages=2");
  if (mode === "rotations") args.push("--rotate=+90:1-z");
  if (mode === "removals") args.push("--remove-info", "--remove-metadata", "--remove-structure", "--remove-page-labels");
  const files = new Map([["in.pdf", input]]);
  let expected;
  if (mode === "empty" && layout.includes("--linearize")) {
    await assert.rejects(runQpdfCli(args, files), /Cannot linearize a PDF with no pages/);
    expected = { exitCode: 2, stdout: "", stderr: "qpdf: Cannot linearize a PDF with no pages\n" };
  } else expected = await runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file linearization I/O forbidden"); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const execution = createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(bytes: Uint8Array) { assert.ok(bytes.buffer.byteLength <= 65536); stdout.push(bytes.slice()); await Promise.resolve(); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
  if (expected.exitCode === 2 && mode === "empty") {
    await assert.rejects(async () => execution, /Cannot linearize a PDF with no pages/);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    return;
  }
  const result = await execution;
  assert.equal(result.exitCode, expected.exitCode); assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
  for (const [name, bytes] of files) {
    if (name === "in.pdf" && mode !== "replace") continue;
    const actualBytes = name === "-" ? new Uint8Array(Buffer.concat(stdout)) : await readFuseFile(fs, "/" + name);
    if (mode === "encrypted") assert.deepEqual(PdfDocument.load(actualBytes, { password: "reader" }).save(), PdfDocument.load(bytes, { password: "reader" }).save());
    else if (mode.startsWith("split") && layout.includes("--set-page-labels")) {
      // Label objects are allocated before pages by the buffered copier and after
      // pages by the retained copier; object numbers need not match.
      const actual = PdfDocument.load(actualBytes), expectedDoc = PdfDocument.load(bytes);
      assert.deepEqual(actual.getMetadata(), expectedDoc.getMetadata());
      assert.deepEqual(actual.getPages().map(page => page.getRawContentStream()), expectedDoc.getPages().map(page => page.getRawContentStream()));
      const report = await runQpdfCli([name, "--json", "--json-key=pagelabels"], new Map([[name, actualBytes]]));
      const expectedReport = await runQpdfCli([name, "--json", "--json-key=pagelabels"], files);
      assert.equal(report.exitCode, 0, report.stderr);
      assert.deepEqual(JSON.parse(report.stdout).pagelabels, JSON.parse(expectedReport.stdout).pagelabels);
    }
    else assert.deepEqual(actualBytes, bytes, name);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
