import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { htmlFormat } from "./index.js";

it.each(["html32", "html40", "html40frag", "xhtml", "xhtml_range"])("preserves email and web hyperlinks when exporting %s", async format => {
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  try {
    const workbook = await engine.readWorkbook({ kind: "stream", filename: "links.html", source: [
      new TextEncoder().encode('<table><tr><td><a href="https://example.com/">web</a></td><td><a href="mailto:a@b.co">mail</a></td><td><a href="mailto:&quot;name&quot;@b.co">quoted</a></td></tr></table>')
    ] }, {}, operation);
    const chunks: Uint8Array[] = [];
    await engine.writeWorkbook(workbook, { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } },
      { exportType: `Gnumeric_html:${format}` }, operation);
    const output = chunks.map(bytes => new TextDecoder().decode(bytes)).join("");
    expect(output).toContain('<a href="https://example.com/">');
    expect(output).toContain('<a href="mailto:a@b.co">');
    expect(output).toContain('<a href="mailto:%22name%22@b.co">');
  } finally { await engine.dispose(); }
});

it("preserves whitespace in html and head at its original row position", async () => {
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  try {
    const workbook = await engine.readWorkbook({ kind: "stream", filename: "formatted.html", source: [
      new TextEncoder().encode(' \n<html>\n<head>\n<title>T</title>\n</head>\n<body>\n<table><tr><td>A</td></tr></table>\n</body>\n</html>\n')
    ] }, {}, operation);
    expect(workbook.sheets[0]!.cells.map(cell => [cell.row, cell.column, cell.value])).toEqual([
      [0, 1, { kind: "string", value: "\n" }],
      [1, 1, { kind: "string", value: "\n" }],
      [2, 1, { kind: "string", value: "T" }],
      [3, 1, { kind: "string", value: "\n" }],
      [4, 1, { kind: "string", value: "\n" }],
      [5, 1, { kind: "string", value: "\n" }],
      [6, 0, { kind: "string", value: "A" }],
      [7, 1, { kind: "string", value: "\n" }],
      [8, 1, { kind: "string", value: "\n" }]
    ]);
  } finally { await engine.dispose(); }
});

it("reads and writes a table with only the HTML formats selected", async () => {
  const engine = createEngine({ formats: [htmlFormat] });
  const operation = { signal: new AbortController().signal };
  try {
    expect(engine.listServices("read").map(service => service.id)).toEqual(["Gnumeric_html:html"]);
    expect(engine.listServices("write").map(service => service.id).sort()).toEqual([
      "Gnumeric_html:html32", "Gnumeric_html:html40", "Gnumeric_html:html40frag",
      "Gnumeric_html:xhtml", "Gnumeric_html:xhtml_range"
    ]);
    const workbook = await engine.readWorkbook({ kind: "stream", filename: "sales.html", source: [
      new TextEncoder().encode('<table><caption>Sales</caption><tr><td>Tea &amp; coffee</td><td>42.5</td></tr></table>')
    ] }, {}, operation);
    expect(workbook.sheets).toHaveLength(1);
    expect(workbook.sheets[0]!.name).toBe("Sales");
    expect(workbook.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "string", value: "Tea & coffee" }, { kind: "number", value: 42.5 }
    ]);
    const chunks: Uint8Array[] = [];
    await engine.writeWorkbook(workbook, { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } },
      { exportType: "Gnumeric_html:html40frag" }, operation);
    expect(chunks.map(bytes => new TextDecoder().decode(bytes)).join("")).toContain("Tea &amp; coffee");
    const roundtrip = await engine.readWorkbook({ kind: "stream", filename: "roundtrip.html", source: chunks }, {}, operation);
    expect(roundtrip.sheets[0]!.cells.map(cell => cell.value)).toEqual(workbook.sheets[0]!.cells.map(cell => cell.value));
  } finally { await engine.dispose(); }
});
