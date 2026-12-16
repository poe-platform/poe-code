import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";

function pdf(ids: readonly (string | null)[] | undefined, marker: number) {
  const document = PdfDocument.create();
  document.addPage([100 + marker, 200]);
  const catalog = document.cos.resolveDict(document.cos.rootRef)!;
  if (ids) {
    const intents = ids.map(id => {
      const intent = cosDict({ Type: cosName("OutputIntent"), S: cosName("GTS_PDFX"), Info: cosString(`profile ${marker}`),
        DestOutputProfile: document.cos.allocateObject(cosStream(new Uint8Array([marker, 2, 3]), { dict: cosDict({ N: cosNumber(3) }) })), });
      if (id !== null) dictSet(intent, "OutputConditionIdentifier", document.cos.allocateObject(cosString(id)));
      return document.cos.allocateObject(intent);
    });
    dictSet(catalog, "OutputIntents", document.cos.allocateObject(cosArray(intents)));
  }
  dictSet(catalog, "PageMode", cosName("FullScreen"));
  return document.save();
}

// https://gitlab.freedesktop.org/poppler/poppler/-/blob/poppler-24.08.0/utils/pdfunite.cc
// Poppler 24.08.0: first-source dictionaries survive identifier
// intersection. A later absent/empty array warns and stops further filtering.
const cases = [
  { name: "single source", inputs: [["print"]], expected: ["print"], stderr: "" },
  { name: "matching identifiers retain the first profile", inputs: [["print", "proof"], ["proof", "print", "extra"]], expected: ["print", "proof"], stderr: "" },
  { name: "different identifiers", inputs: [["print", "proof"], ["print"]], expected: ["print"], stderr: "Syntax Warning: Output intent proof missing in pdf in1.pdf, removed\n" },
  { name: "no common identifier", inputs: [["print"], ["proof"]], expected: [], stderr: "Syntax Warning: Output intent print missing in pdf in1.pdf, removed\n" },
  { name: "invalid first identifier", inputs: [["print", null], ["print"]], expected: ["print"], stderr: "Syntax Warning: Invalid output intent dict, missing required OutputConditionIdentifier\n" },
  { name: "plain documents", inputs: [undefined, undefined], expected: [], stderr: "" },
  { name: "only later source has intents", inputs: [undefined, ["print"]], expected: [], stderr: "" },
  { name: "later empty array stops filtering", inputs: [["print"], [], ["proof"]], expected: ["print"], stderr: "Syntax Warning: Output intents differs, remove them all\n" },
  { name: "later absent array stops filtering", inputs: [["print"], undefined, ["proof"]], expected: ["print"], stderr: "Syntax Warning: Output intents differs, remove them all\n" },
] as const;

for (const mode of ["buffered", "retained"]) for (const scenario of cases) it(`${mode}: output intents ${scenario.name}`, async () => {
  const inputs = scenario.inputs.map((ids, index) => pdf(ids, index + 1));
  const files = new Map(inputs.map((input, index) => [`in${index}.pdf`, input]));
  const fs = createMemoryFuseFileSystem();
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  const args = [...files.keys(), "out.pdf"];
  let stderr = "", stdout = "";
  try {
    const result = mode === "buffered" ? await runPdfuniteCli(args, files) : await createPdfuniteCommand().execute({
      command: "pdfunite", args, fs, memoryBudget, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if ("stderr" in result) { stderr = result.stderr; stdout = result.stdout; }
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, "");
    assert.equal(stderr, scenario.stderr);
    const output = PdfDocument.load(mode === "buffered" ? files.get("out.pdf")! : await readFuseFile(fs, "/out.pdf"));
    const catalog = output.cos.resolveDict(output.cos.rootRef)!;
    const intents = output.cos.resolveArray(dictGet(catalog, "OutputIntents"))?.items ?? [];
    assert.deepEqual(intents.map(node => {
      const intent = output.cos.resolveDict(node)!;
      const id = output.cos.resolve(dictGet(intent, "OutputConditionIdentifier"))!;
      assert.equal(id.kind, "string");
      const profile = output.cos.resolve(dictGet(intent, "DestOutputProfile"))!;
      assert.equal(profile.kind, "stream");
      if (profile.kind === "stream") assert.deepEqual(output.cos.decodeStream(profile), new Uint8Array([1, 2, 3]));
      return id.kind === "string" ? decodePdfString(id) : "";
    }), scenario.expected);
    assert.equal(dictGet(catalog, "PageMode"), undefined);
    assert.deepEqual(output.getPages().map(page => page.getSize()), inputs.map((_, index) => ({ width: 101 + index, height: 200 })));
    for (const [index, input] of inputs.entries()) {
      assert.deepEqual(files.get(`in${index}.pdf`), input);
      assert.deepEqual(await readFuseFile(fs, `/in${index}.pdf`), input);
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.equal(memoryBudget.liveBytes, 0);
  } finally { memoryBudget.close(); await fs.destroy(); }
});
