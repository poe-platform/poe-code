import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  for (const [output, base] of [
    ["result.html", "result.html"],
    ["result", "result"],
    ["result.xml", "result"],
    ["result.pdf", "result.pdf"],
    ["sub/report.html", "sub/report.html"],
    [undefined, "input"]
  ] as const) {
    test(`XML output filenames (${route}, ${output ?? "default"})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
      page.drawText("XML filename", { x: 10, y: 70, size: 10 });
      page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 10, y: 10, width: 10, height: 10 });
      const input = doc.save(), existing = new TextEncoder().encode("Existing HTML");
      const files = new Map<string, Uint8Array>([["input.pdf", input.slice()], ["result.html", existing]]);
      const args = ["-xml", "input.pdf", ...(output ? [output] : [])];
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/sub");
        for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({
          command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } }
        });
        assert.equal(result.exitCode, 0);
        for (const dir of ["", "sub/"]) for (const entry of await readFuseDirectory(fs, "/" + dir)) {
          if (entry.type === "file") files.set(dir + new TextDecoder().decode(entry.name), await readFuseFile(fs, "/" + dir + new TextDecoder().decode(entry.name)));
        }
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
        assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      }
      assert.deepEqual([...files.keys()].sort(), ["input.pdf", "result.html", `${base}.xml`, `${base}-1_1.png`].sort());
      const xml = new TextDecoder().decode(files.get(`${base}.xml`));
      assert.ok(xml.startsWith('<?xml version="1.0"'));
      assert.ok(xml.includes("XML filename"));
      assert.ok(xml.includes(`src="${base.slice(base.lastIndexOf("/") + 1)}-1_1.png"`));
      assert.deepEqual(files.get("input.pdf"), input);
      assert.deepEqual(files.get("result.html"), existing);
    });
  }
}
