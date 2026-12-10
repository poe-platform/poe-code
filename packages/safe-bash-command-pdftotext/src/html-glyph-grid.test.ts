import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";
import positions from "./fixtures/pdfjs-issue8424-positions.json" with { type: "json" };

// Mozilla pdf.js issue8424.pdf, revision 9e2f31c8438ce32e38c4ef686c4698778315e708 (Apache-2.0).
// SHA256 a84a85f3620d30d9e61092a25ced56393093200767e54fbdf161715584ee0b73.
// The wide control changes only horizontal TD spacing to 2; positions are from Poppler 26.08.
for (const wide of [false, true]) for (const route of ["retained", "async", "sync"]) for (const xml of [false, true]) {
  test(`preserves every close-spaced glyph position (wide=${wide}, ${route}, XML=${xml})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdfjs-issue8424${wide ? "-wide" : ""}.pdf`, import.meta.url)));
    const path = xml ? "/output.xml" : "/output.html";
    const args = [...(xml ? ["-xml", "-hidden"] : ["-c", "-s", "-noframes", "-enc", "UTF-8"]), "-i", "/input.pdf", path];
    let output: string;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      output = new TextDecoder().decode(await readFuseFile(fs, path));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["/input.pdf", input]]);
      const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      output = new TextDecoder().decode(files.get(path)!);
    }
    const elements = output.split("\n").filter(line => line.includes(xml ? "<text " : "<p style="));
    assert.equal(elements.length, 94);
    for (const position of positions) {
      const left = wide ? 15 + [15, 50, 84, 119, 153, 188].indexOf(position.left) * 48 : position.left;
      const coordinate = xml ? `top="${position.top}" left="${left}"` : `top:${position.top}px;left:${left}px;`;
      const element = elements.find(line => line.includes(coordinate));
      assert.ok(element, `Missing ${position.text} at ${coordinate}`);
      assert.equal(element.slice(element.indexOf(">") + 1, element.lastIndexOf("<")), position.text);
    }
  });
}
