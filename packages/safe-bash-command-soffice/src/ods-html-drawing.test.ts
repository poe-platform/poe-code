import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core (MPL-2.0), revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// chart2/qa/extras/chart2dump/data/percent_stacked_column_chart.ods
// SHA256: 84cd4f898787996eb4bd707c5ae177a3682bd46b52cd7589b90a7288a13bda14.
const original = new Uint8Array(readFileSync(new URL("./fixtures/percent-stacked-column-chart.ods", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
type Node = DefaultTreeAdapterMap["node"];
function elements(node: Node, tag: string): DefaultTreeAdapterMap["element"][] {
  return [...("tagName" in node && node.tagName === tag ? [node] : []), ...("childNodes" in node ? node.childNodes.flatMap(child => elements(child, tag)) : [])];
}
function text(node: Node): string { return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : ""; }
for (const route of ["async", "command"]) for (const chart of [true, false]) {
  it(`ODS HTML ${chart ? "exports a placed chart" : "exports the chart-free control"} (${route})`, async () => {
    const entries = readZipArchiveEntries(original);
    if (!chart) {
      const xml = new TextDecoder().decode(entries.get("content.xml"));
      const start = xml.indexOf("<draw:frame "), end = xml.indexOf("</draw:frame>", start);
      assert.ok(start >= 0 && end > start);
      // Remove only the placed frame; keep embedded parts, namespaces, cells and styles.
      entries.set("content.xml", encode(xml.slice(0, start) + xml.slice(end + "</draw:frame>".length)));
    }
    const input = chart ? original : createStoredZipArchive(Object.fromEntries(entries));
    for (const existing of [false, true]) {
      const saved = encode("existing HTML"), files = new Map([["/input.ods", input]]);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      if (existing) { files.set("/input.html", saved); await writeFuseFile(fs, "/input.html", saved); }
      const args = ["--headless", "--convert-to", "html", "/input.ods"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      const output = route === "async" ? files.get("/input.html") : await readFuseFile(fs, "/input.html").catch(() => undefined);
      const error = "stderr" in result ? result.stderr : stderr;
      {
        assert.equal(result.exitCode, 0, error);
        const html = new TextDecoder().decode(output);
        assert.ok(html.includes("Mo_példa_06_a"));
        assert.ok(html.includes('colspan="6"'));
        assert.ok(html.includes("Ft"));
        assert.equal(elements(parse(html), "img").length, chart ? 1 : 0);
        if (chart) assert.ok(elements(parse(html), "img")[0]!.attrs.some(a => a.name === "src" && a.value.startsWith("data:image/png;base64,")));
        const rows = elements(parse(html), "tr");
        const values = rows.map(row => elements(row, "td").map(text));
        assert.equal(values.length, 14);
        assert.equal(values.flat().filter(Boolean).length, 72);
        assert.deepEqual(values[7], Array(8).fill(""));
        assert.deepEqual(values.slice(2, 7).map(row => row.slice(0, 6)), [
          ["Inkjet", "88", "162", "96", "129", "475"],
          ["Leser", "35", "50", "60", "88", "233"],
          ["Multifunction", "20", "55", "40", "100", "215"],
          ["Picture", "15", "30", "45", "60", "150"],
          ["Total", "158", "297", "241", "377", "1073"]
        ]);
        assert.deepEqual(values.slice(10).map(row => row.map(value => value.trim())), [
          ["Inkjet", "49,990 Ft", "", "Inkjet", "4,399,120 Ft", "8,098,380 Ft", "4,799,040 Ft", "6,448,710 Ft"],
          ["Leser", "89,990 Ft", "", "Leser", "3,149,650 Ft", "4,499,500 Ft", "5,399,400 Ft", "7,919,120 Ft"],
          ["Multifunction", "79,990 Ft", "", "Multifunction", "1,599,800 Ft", "4,399,450 Ft", "3,199,600 Ft", "7,999,000 Ft"],
          ["Picture", "166,990 Ft", "", "Picture", "2,504,850 Ft", "5,009,700 Ft", "7,514,550 Ft", "10,019,400 Ft"]
        ]);
        assert.deepEqual(elements(rows[8]!, "td").map(td => td.attrs.find(a => a.name === "colspan")?.value), ["2", undefined, "5"]);
      }
      assert.deepEqual(route === "async" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
    }
  });
}

for (const hidden of [false, true]) it(`checks sheet-level drawing frames only on visible sheets (hidden=${hidden})`, async () => {
  const input = createStoredZipArchive({ "content.xml": encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
    <office:automatic-styles><style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet>
    <table:table table:name="Grid"><table:table-row><table:table-cell office:value-type="string"><text:p>Visible</text:p></table:table-cell></table:table-row></table:table>
    <table:table table:name="Chart" ${hidden ? 'table:style-name="hidden"' : ""}><table:shapes><draw:frame><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes></table:table>
    </office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, hidden ? 0 : 1, result.stderr);
  if (hidden) {
    const html = new TextDecoder().decode(files.get("/input.html"));
    assert.ok(html.includes("Visible"));
    assert.ok(!html.includes("Chart"));
  } else {
    assert.ok(result.stderr.includes("Missing Calc chart data"));
    assert.ok(!files.has("/input.html"));
  }
});

it("embeds the original worksheet photo in HTML without external resources", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/worksheet-photo.ods", import.meta.url)));
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const images = elements(parse(new TextDecoder().decode(files.get("/input.html"))), "img");
  assert.equal(images.length, 1);
  const src = images[0]!.attrs.find(a => a.name === "src")!.value;
  const original = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
  assert.deepEqual(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"), Buffer.from(original));
  assert.deepEqual(files.get("/input.ods"), input);
});

it("keeps an existing HTML destination when drawing output exceeds the command budget", async () => {
  const fs = createMemoryFuseFileSystem(), saved = encode("keep HTML");
  await writeFuseFile(fs, "/input.ods", original);
  await writeFuseFile(fs, "/input.html", saved);
  await assert.rejects(async () => createSofficeCommand({ limits: { maxOutputBytes: 64 } }).execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "html", "/input.ods"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} }
  }), /Output byte limit exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), original);
});
