import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument, cosStream, dictDelete, flattenDocumentFormFields } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  test(`quarter-turned HTML keeps its baseline anchor when text length changes (${route})`, async () => {
    for (const rotation of [0, 90, 270] as const) for (const direction of [1, -1]) for (const text of ["Rot", "Rot-ccw field"]) {
      const doc = PdfDocument.create(), page = doc.addPage([300, 300]);
      page.drawText("", { x: 0, y: 0, size: 18, font: "Courier" });
      page.setRotation(rotation);
      const inverse = rotation === 90 ? "0 1 -1 0 300 0" : rotation === 270 ? "0 -1 1 0 0 300" : "1 0 0 1 0 0";
      page.setRawContentStream(`q ${inverse} cm BT /F1 18 Tf 0 ${direction} ${-direction} 0 150 150 Tm (${text}) Tj ET Q`);
      const input = doc.save();
      const html = await convert(route, input);
      // Native Poppler: the Courier ascent is 0.629em in either direction.
      assert.ok(html.includes('top:208px;left:225px;'), html);
      assert.ok(html.includes(`>${text}</p>`), html);
    }
  });
}

async function convert(route: string, input: Uint8Array) {
  const args = ["-c", "-s", "-noframes", "-i", "/input.pdf", "/output.html"];
  let html: string;
  if (route === "command") {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const carrier = createCommandArguments(args);
    const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0);
    html = new TextDecoder().decode(await readFuseFile(fs, "/output.html"));
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const files = new Map([["/input.pdf", input]]);
    const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    html = new TextDecoder().decode(files.get("/output.html"));
    assert.deepEqual(files.get("/input.pdf"), input);
  }
  return html;
}

for (const route of ["command", "async", "sync"]) {
  test(`qpdf appearance and flattened content keep the same HTML anchor (${route})`, async () => {
    const original = new Uint8Array(await readFile(new URL("./fixtures/qpdf-quarter-turn.pdf", import.meta.url)));
    for (const short of [false, true]) for (const flattened of [false, true]) {
      const doc = PdfDocument.load(original);
      if (short) {
        const appearance = doc.cos.objects.get(12)!.value;
        assert.equal(appearance.kind, "stream");
        if (appearance.kind !== "stream") throw new Error("Missing appearance");
        const content = new TextDecoder().decode(doc.cos.decodeStream(appearance));
        assert.ok(content.includes("(Rot-ccw field)"));
        dictDelete(appearance.dict, "Filter");
        doc.cos.setObject(12, cosStream(new TextEncoder().encode(content.replace("(Rot-ccw field)", "(Rot)")), { dict: appearance.dict }));
      }
      if (flattened) flattenDocumentFormFields(doc.cos);
      const html = await convert(route, short || flattened ? doc.save() : original);
      const label = html.split("\n").find(line => line.endsWith(`>${short ? "Rot" : "Rot-ccw field"}</p>`));
      assert.ok(label?.includes("top:675px;left:575px;"), label);
      const horizontal = html.split("\n").find(line => line.endsWith(">Formy field</p>"));
      assert.ok(horizontal?.includes("top:461px;left:108px;"), horizontal);
      assert.ok(html.includes('<a href="https://www.qbilt.org/">https://www.qbilt.org</a>'));
    }
  });
}
