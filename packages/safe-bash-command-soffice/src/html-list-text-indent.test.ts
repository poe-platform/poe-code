import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./command.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM TXT output, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Ignore BOM and bullet selection:
// this comparison owns exact whitespace and visible content only.
const cases = [
  {name: "ol-I-depth-3",
    body: '<ol type="I"><li>Level1<ol type="I"><li>Level2<ol type="I"><li>Level3</li><li>Sibling3</li></ol></li><li>Sibling2</li></ol></li><li>Sibling1</li></ol>',
    expected: "    I. Level1\n        I. Level2\n            I. Level3\n            II. Sibling3\n        II. Sibling2\n    II. Sibling1\n"},
  {name: "mixed-four-levels",
    body: '<ol><li>Level1<ul><li>Level2<ol><li>Level3<ul><li>Level4</li><li>Sibling4</li></ul></li><li>Sibling3</li></ol></li><li>Sibling2</li></ul></li><li>Sibling1</li></ol>',
    expected: "    1. Level1\n        ◦ Level2\n            1. Level3\n                • Level4\n                • Sibling4\n            2. Sibling3\n        ◦ Sibling2\n    2. Sibling1\n"},
  {name: "internal-break",
    body: '<ul><li>Alpha<br>Continuation</li><li>Beta</li></ul>',
    expected: "    • Alpha\nContinuation\n    • Beta\n"},
  {name: "paragraph-continuation",
    body: '<ul><li><p>Alpha</p><p>Continuation</p></li><li>Beta</li></ul>',
    expected: "    • Alpha\n      Continuation\n    • Beta\n"}
];

for (const sample of cases) test(`HTML TXT list indentation: ${sample.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Before</p>${sample.body}<p>After</p></body></html>`);
  try {
    await writeFuseFile(fs, "/list.html", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/list.html"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const actual = new TextDecoder().decode(await readFuseFile(fs, "/output/list.txt"));
    assert.equal(actual.replaceAll("◦", "•").replaceAll("▪", "•"),
      `Before\n${sample.expected}After\n`.replaceAll("◦", "•").replaceAll("▪", "•"));
    assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
  } finally {await fs.destroy();}
});
