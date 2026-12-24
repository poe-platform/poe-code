import assert from "node:assert/strict";
import {test} from "node:test";
import {runSofficeCliSync} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM TXT output, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, ul-{type}-depth-{1..4}.
// All four authored types produce the same text at each depth.
const expected = [
  "    • Level1\n    • Sibling1\n",
  "    • Level1\n        ◦ Level2\n        ◦ Sibling2\n    • Sibling1\n",
  "    • Level1\n        ◦ Level2\n            ▪ Level3\n            ▪ Sibling3\n        ◦ Sibling2\n    • Sibling1\n",
  "    • Level1\n        ◦ Level2\n            ▪ Level3\n                • Level4\n                • Sibling4\n            ▪ Sibling3\n        ◦ Sibling2\n    • Sibling1\n"
];

for (const type of ["", "disc", "circle", "square"]) for (const [index, text] of expected.entries()) {
  test(`HTML TXT ${type || "default"} bullets at depth ${index + 1}`, () => {
    let body = "";
    for (let level = index + 1; level > 0; level--)
      body = `<ul ${type ? `type="${type}"` : ""}><li>Level${level}${body}</li><li>Sibling${level}</li></ul>`;
    const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p>Before</p>${body}<p>After</p></body></html>`);
    const original = input.slice(), files = new Map([["/list.html", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "txt", "--outdir", "/output", "/list.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/output/list.txt")), `Before\n${text}After\n`);
    assert.deepEqual(files.get("/list.html"), original);
    assert.deepEqual([...files.keys()], ["/list.html", "/output/list.txt"]);
  });
}
