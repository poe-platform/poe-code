import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosDict, cosNumber } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const linearize of [false, true]) it(`detects linearization from the first physical object (${linearize})`, async () => {
  const doc = PdfDocument.create(); doc.addPage([100, 200]);
  // A later dictionary with this key is not the linearization dictionary.
  doc.cos.allocateObject(cosDict({ Unselected: cosNumber(1) }));
  const input = Buffer.from(Buffer.from(doc.save({ linearize })).toString("latin1").replace("/Unselected", "/Linearized"), "latin1");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  let output = "";
  const carrier = createCommandArguments(["in.pdf"]);
  const result = await createPdfinfoCommand().execute({ command: "pdfinfo", args: carrier.args, argumentValues: carrier,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.match(output, new RegExp(`Optimized:\\s+${linearize ? "yes" : "no"}`));
  const expected = { exitCode: 0, stdout: output, stderr: "" };
  assert.deepEqual(inspectPdfBytes(input), expected);
  assert.deepEqual(await runPdfinfoCli(["in.pdf"], new Map([["in.pdf", input]])), expected);
  assert.deepEqual(await runPdfinfoCli(["-"], new Map(), input), {
    ...expected, stdout: output.replace(`${input.length} bytes`, "0 bytes"),
  });
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
