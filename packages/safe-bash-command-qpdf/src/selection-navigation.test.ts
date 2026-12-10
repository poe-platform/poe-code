import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function fixture(prefix: string, encrypted = false) {
  const doc = PdfDocument.create();
  for (let i = 1; i <= 4; i++) doc.addPage([100 + i, 200]);
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(root, "Metadata", doc.cos.allocateObject(cosStream(new TextEncoder().encode(`<x:xmpmeta xmlns:x="adobe:ns:meta/">${prefix} XMP-only document identifier</x:xmpmeta>`), {
    dict: cosDict({ Type: cosName("Metadata"), Subtype: cosName("XML") }), compress: true
  })));
  const outlines = cosDict({ Type: cosName("Outlines"), Count: cosNumber(4) });
  const outlineRef = doc.cos.allocateObject(outlines);
  const entries = doc.getPages().map((page, i) => cosDict({ Title: cosString(`${prefix} ${i + 1}`), Parent: outlineRef,
    Dest: cosArray([page.ref, cosName("Fit")]) }));
  const refs = entries.map(entry => doc.cos.allocateObject(entry));
  entries.forEach((entry, i) => {
    if (i) dictSet(entry, "Prev", refs[i - 1]!);
    if (i + 1 < refs.length) dictSet(entry, "Next", refs[i + 1]!);
  });
  dictSet(outlines, "First", refs[0]!); dictSet(outlines, "Last", refs[3]!); dictSet(root, "Outlines", outlineRef);
  dictSet(root, "PageLabels", cosDict({ Kids: cosArray([
    doc.cos.allocateObject(cosDict({ Nums: cosArray([cosNumber(0), cosDict({ S: cosName("r") })]) })),
    doc.cos.allocateObject(cosDict({ Nums: cosArray([cosNumber(2), cosDict({ S: cosName("D"), P: cosString(`${prefix}-`) })]) }))
  ]) }));
  const data = doc.cos.allocateObject(cosStream(new TextEncoder().encode(`${prefix} attachment\n`), { compress: false }));
  const file = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(`${prefix}.txt`), EF: cosDict({ F: data }) }));
  dictSet(root, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString(`${prefix}.txt`), file]) }),
    Dests: cosDict({ Names: cosArray([cosString("last"), cosArray([doc.getPage(3).ref, cosName("Fit")])]) }) }));
  dictSet(entries[3]!, "Dest", cosString("last"));
  return doc.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
}

const cases = [
  { name: "single", specs: [".", "1"], primary: [1], labels: [[0, "r", 1, ""]] },
  { name: "duplicate first", specs: [".", "1,1"], primary: [1, 1], labels: [[0, "r", 1, ""], [1, "r", 1, ""]] },
  { name: "remove metadata", removeMetadata: true, specs: [".", "1,1"], primary: [1, 1], labels: [[0, "r", 1, ""], [1, "r", 1, ""]] },
  { name: "all", specs: [".", "1-z"], primary: [1, 2, 3, 4], labels: [[0, "r", 1, ""], [2, "D", 1, "main-"]] },
  { name: "reorder", specs: [".", "4,1,3,2"], primary: [4, 1, 3, 2], labels: [[0, "D", 2, "main-"], [1, "r", 1, ""], [2, "D", 1, "main-"], [3, "r", 2, ""]] },
  { name: "encrypted primary", encrypted: true, specs: [".", "2,4"], primary: [2, 4], labels: [[0, "r", 2, ""], [1, "D", 2, "main-"]] },
  { name: "drop", specs: [".", "2,4"], primary: [2, 4], labels: [[0, "r", 2, ""], [1, "D", 2, "main-"]] },
  { name: "duplicate", specs: [".", "2,2,1"], primary: [2, 2, 1], labels: [[0, "r", 2, ""], [1, "r", 2, ""], [2, "r", 1, ""]] },
  { name: "no selected pages", specs: [".", "1-z,x1-z"], primary: [], labels: [] },
  { name: "repeated specs", specs: [".", "4", ".", "1-2", ".", "4"], primary: [4, 1, 2, 4], labels: [[0, "D", 2, "main-"], [1, "r", 1, ""], [3, "D", 2, "main-"]] },
  { name: "collate", specs: [".", "1-2", "other.pdf", "3-4"], collate: true, primary: [1, 0, 2, 0], labels: [[0, "r", 1, ""], [1, "D", 1, "other-"], [2, "r", 2, ""], [3, "D", 2, "other-"]] },
  { name: "secondary only", specs: ["other.pdf", "1-2"], primary: [0, 0], labels: [[0, "r", 1, ""]] },
  { name: "empty primary", specs: ["other.pdf", "3-4"], empty: true, primary: [0, 0], labels: [[0, "D", 1, "other-"]] },
] as const;

for (const mode of ["sync", "buffered", "retained"]) for (const scenario of cases) it(`preserves selected PDF navigation: ${scenario.name} (${mode})`, async () => {
  const empty = "empty" in scenario, files = new Map([["main.pdf", fixture("main", "encrypted" in scenario)], ["other.pdf", fixture("other")]]);
  const args = [...("removeMetadata" in scenario ? ["--remove-metadata"] : []), empty ? "--empty" : "main.pdf", ...("encrypted" in scenario ? ["--password=reader", "--decrypt"] : []), ...("collate" in scenario ? ["--collate"] : []), "--pages", ...scenario.specs, "--", "out.pdf"];
  let output: Uint8Array;
  if (mode === "retained") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file navigation I/O forbidden"); };
      const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
    } });
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
    assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/out.pdf");
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const result = await (mode === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
  }
  const inspection = runQpdfCliSync(["--json", "--json-key=outlines", "--json-key=pagelabels", "--json-key=attachments", "out.pdf"], new Map([["out.pdf", output]]));
  assert.equal(inspection.exitCode, 0, inspection.stderr);
  const json = JSON.parse(inspection.stdout);
  assert.deepEqual(json.outlines.map((entry: { title: string; destpageposfrom1: number | null }) => [entry.title, entry.destpageposfrom1]),
    empty ? [] : [1, 2, 3, 4].map(page => [`main ${page}`, (scenario.primary as readonly number[]).includes(page) ? (scenario.primary as readonly number[]).indexOf(page) + 1 : null]));
  assert.deepEqual(json.pagelabels.map((entry: { index: number; label: Record<string, unknown> }) => [entry.index, String(entry.label["/S"]).slice(1), entry.label["/St"] ?? 1, String(entry.label["/P"] ?? "u:").slice(2)]), scenario.labels);
  assert.deepEqual(Object.keys(json.attachments), empty ? [] : ["main.txt"]);
  if (!empty) {
    const attachment = runQpdfCliSync(["--show-attachment=main.txt", "out.pdf"], new Map([["out.pdf", output]]));
    assert.equal(attachment.exitCode, 0); assert.equal(Buffer.from(attachment.stdoutBytes ?? attachment.stdout).toString(), "main attachment\n");
  }
  const saved = PdfDocument.load(output);
  const metadata = dictGet(saved.cos.resolveDict(saved.cos.rootRef)!, "Metadata");
  if (empty || "removeMetadata" in scenario) assert.equal(metadata, undefined);
  else {
    const stream = saved.cos.resolve(metadata);
    assert.equal(stream?.kind, "stream");
    if (stream?.kind === "stream") assert.equal(new TextDecoder().decode(saved.cos.decodeStream(stream)),
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">main XMP-only document identifier</x:xmpmeta>');
  }
  assert.equal(saved.getPageCount(), scenario.primary.length);
});

it("keeps existing output and releases navigation storage when the output budget is exceeded", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/main.pdf", fixture("main"));
  const previous = new TextEncoder().encode("existing output"); await writeFuseFile(fs, "/out.pdf", previous);
  await assert.rejects(async () => createQpdfCommand({ limits: { maxOutputBytes: 32 } }).execute({
    command: "qpdf", args: ["main.pdf", "--pages", ".", "4,1", "--", "out.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: { async write() { assert.fail("Unexpected output"); } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
  }), /limit/i);
  assert.deepEqual(await readFuseFile(fs, "/out.pdf"), previous);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
