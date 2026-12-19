import assert from "node:assert/strict";
import test from "node:test";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { neatoCommands } from "../../src/commands/neato/index.js";

test("bundled neato keeps retained label text inside the SVG canvas", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(neatoCommands());
  try {
    const result = await shell.exec("neato -n2 -Tsvg", {
      stdin: 'digraph G { a[pos="0,0"]; b[pos="180,30"]; a->b [pos="e,150,25 30,10 70,20 110,30 140,25",label="long chart label",lp="260,103"]; }'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const svg = parseXml(result.stdout);
    const attr = (element: XmlElement, name: string) =>
      element.attributes.find(attribute => attribute.name === name)!.value;
    const [, , width] = attr(svg, "viewBox").split(" ").map(Number);
    const text: XmlElement[] = [];
    const visit = (element: XmlElement) => {
      if (element.name === "text") text.push(element);
      element.children.forEach(visit);
    };
    visit(svg);
    assert.equal(text.length, 3);
    for (const element of text) {
      assert.equal(attr(element, "text-anchor"), "middle");
      const x = Number(attr(element, "x"));
      const half = Number(attr(element, "textLength")) / 2;
      assert.ok(x - half >= 0);
      assert.ok(x + half <= width!);
    }
  } finally {
    await shell.dispose();
  }
});
