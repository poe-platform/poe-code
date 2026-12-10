import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "ordinary"]) test(`TCPDF preserves Courier leaders and DejaVu headings (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-basicapi.pdf", import.meta.url)));
  const args = ["-xml", "-hidden", "-i", "/input.pdf", "-"]; let output = "";
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
    const carrier = createCommandArguments(args);
    const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } else {
    const result = runPdftohtmlCliSync(args, new Map([["/input.pdf", input]]));
    assert.equal(result.exitCode, 0); output = result.stdout;
  }
  const fonts = output.split("\n").filter(line => line.includes("<fontspec "));
  const courier = fonts.filter(line => line.includes('family="Courier"'));
  assert.equal(courier.length, 1);
  assert.ok(courier[0]!.includes('size="18"'));
  const courierId = courier[0]!.split('id="')[1]!.split('"')[0]!;
  assert.ok(output.includes(`<text top="180" left="177" width="648" height="14" font="${courierId}"><a href="#page2">${".".repeat(58)} 2</a></text>`));
  assert.ok(output.includes(`<text top="202" left="220" width="605" height="14" font="${courierId}"><a href="#page3">${".".repeat(54)} 3</a></text>`));
  assert.ok(fonts.some(line => line.includes('size="18" family="AAAAAG+DejaVuSans"')));
  assert.ok(fonts.some(line => line.includes('size="17" family="AAAAAE+DejaVuSans"')));
  assert.ok(output.includes('<a href="#page2"><b>Chapter 1 </b></a></text>'));
  assert.ok(output.includes('<a href="#page3">Paragraph 1.1 </a></text>'));
  assert.equal(output.split('<page number="').length, 4);
  assert.ok(output.includes('<item page="2">Chapter 1</item>'));
  assert.ok(output.includes('<outline>\n      <item page="3">Paragraph 1.1</item>\n    </outline>'));
});
