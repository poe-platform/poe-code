import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// Poppler 24.02 emits an img without dimensions for this 16x16 JPEG,
// even though the PDF places it in a 48x48 point rectangle.
for (const route of ["retained", "async", "sync"]) test(`flowing HTML preserves natural image size (${route})`, async () => {
  const input = await readFile(new URL("./fixtures/html-natural-image-size.pdf", import.meta.url));
  for (const ignore of [false, true]) {
    const args = ["-noframes", "-zoom", "1", ...(ignore ? ["-i"] : []), "input.pdf", "out"];
    const files = new Map<string, Uint8Array>([["input.pdf", input]]);
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.pdf", input);
        const argumentValues = createCommandArguments(args);
        let stderr = "";
        const result = await createPdftohtmlCommand().execute({
          command: "pdftohtml", args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name !== "scratch") files.set(name, await readFuseFile(fs, "/" + name));
        }
      } finally { await fs.destroy(); }
    } else {
      const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    const html = new TextDecoder().decode(files.get("out.html"));
    assert.ok(html.includes("Picture label"), html);
    assert.deepEqual([...files.keys()].sort(), ignore ? ["input.pdf", "out.html"] : ["input.pdf", "out-1_1.png", "out.html"]);
    if (ignore) {
      assert.ok(!html.includes("<img"), html);
      continue;
    }
    assert.ok(html.includes('<img src="out-1_1.png"/>'), html);
    const image = decodePng(files.get("out-1_1.png")!);
    assert.equal(image.width, 16);
    assert.equal(image.height, 16);
    const colors = [[220, 20, 30, 255], [19, 180, 40, 255], [30, 50, 209, 255], [240, 199, 19, 255]];
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const offset = (y * 16 + x) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], colors[(y < 8 ? 0 : 2) + (x < 8 ? 0 : 1)]);
    }
  }
});
