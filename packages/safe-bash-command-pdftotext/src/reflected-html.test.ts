import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const mode of ["-c", "-s"]) for (const variant of ["mirror", "half-turn", "identity", "aligned"]) {
  test(`positioned HTML preserves ${variant} text independently of its shared font (${mode})`, async () => {
    const original = new Uint8Array(await readFile(new URL("./fixtures/hebrew-mirrored.pdf", import.meta.url)));
    const doc = PdfDocument.load(original);
    const matrix = variant === "half-turn" ? "-1 0 0 -1" : variant === "identity" ? "1 0 0 1" : "-1 0 0 1";
    if (variant !== "mirror") doc.getPage(0).setRawContentStream(`BT /F1 12 Tf ${variant === "aligned" ? 40 : 150} 160 Td [<01>2<02>2<03>-4<02>2<04>5<05>] TJ ET\nBT /F1 12 Tf ${matrix} 50 40 Tm [<01>5<05>] TJ ET`);
    const input = variant === "mirror" ? original : doc.save();
    const args = [mode, "/input.pdf", "/output.html"];
    let expected: Map<string, Uint8Array> | undefined;
    for (const route of ["command", "async", "sync"]) {
      const files = new Map([["/input.pdf", input]]);
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0);
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name !== "scratch") files.set("/" + name, await readFuseFile(fs, "/" + name));
        }
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
        assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      }
      assert.deepEqual(files.get("/input.pdf"), input);
      const html = new TextDecoder().decode(files.get(mode === "-c" ? "/output-1.html" : "/output-html.html"));
      const paragraphs = html.split("\n").filter(line => line.includes("<p style="));
      assert.equal(paragraphs.length, 2, html);
      const upper = paragraphs.find(line => line.includes("top:41px;"));
      assert.ok(upper, html);
      assert.ok(upper.includes(`left:${variant === "aligned" ? 60 : 225}px;`), html);
      const upperClass = upper.split('class="')[1]!.split('"')[0]!;
      assert.ok(html.includes(`.${upperClass}{font-size:18px;font-family:"BAAAAA+NotoSansHebrew";color:#000000;}`), html);
      if (variant === "identity") {
        assert.ok(!html.includes("transform:"), html);
      } else {
        assert.ok(html.includes(`transform:matrix(-1,0,0,${variant === "half-turn" ? -1 : 1},0,0);transform-origin:left 75%;`), html);
        const lower = paragraphs.find(line => !line.includes(`class="${upperClass}"`));
        assert.ok(lower?.includes("top:221px;left:75px;"), html);
        assert.ok(lower?.endsWith(">ןב</p>"), html);
      }
      if (expected) assert.deepEqual(files, expected, `${route} output bytes`);
      else expected = files;
    }
  });
}
