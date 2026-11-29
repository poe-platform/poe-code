import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const source = createStoredZipArchive({
  "xl/worksheets/sheet1.xml": encode(`<worksheet><sheetData>
    <row><c t="inlineStr"><is><t>item</t></is></c><c t="inlineStr"><is><t>qty</t></is></c><c t="inlineStr"><is><t>price</t></is></c><c t="inlineStr"><is><t>total</t></is></c></row>
    <row><c t="inlineStr"><is><t>widget</t></is></c><c><v>3</v></c><c><v>2.5</v></c><c><f>B2*C2</f><v>7.5</v></c></row>
    <row><c t="inlineStr"><is><t>gadget</t></is></c><c><v>4</v></c><c><v>10</v></c><c><f>B3*C3</f><v>40</v></c></row>
    <row><c t="inlineStr"><is><t>sum</t></is></c><c r="D4"><f>SUM(D2:D3)</f><v>47.5</v></c></row>
    <row><c t="str"><f>IF(B2&lt;4,&quot;a,b&quot;,&quot;c&amp;d&quot;)</f><v>a,b</v></c><c t="b"><f>1&lt;2</f><v>1</v></c><c t="e"><f>1/0</f><v>#DIV/0!</v></c><c><f>SUM(B2:B3)</f></c></row>
  </sheetData></worksheet>`)
});

for (const route of ["sync", "async", "file"]) for (const option of [undefined, "false", "true"]) {
  it(`exports XLSX formulas only when requested (${route}, ${option})`, async () => {
    const spec = option === undefined ? "csv" : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,${option}`;
    const args = ["--headless", "--convert-to", spec, "/calc.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const fs = new MemoryFileSystem();
      await fs.writeFile("/calc.xlsx", source);
      const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
      } });
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await fs.readFile("/calc.csv");
      assert.deepEqual((await fs.readdir("/")).map(entry => entry.name).sort(), ["calc.csv", "calc.xlsx"]);
    } else {
      const files = new Map([["/calc.xlsx", source]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/calc.csv")!;
    }
    assert.equal(new TextDecoder().decode(output), option === "true"
      ? 'item,qty,price,total\nwidget,3,2.5,=B2*C2\ngadget,4,10,=B3*C3\nsum,,,=SUM(D2:D3)\n"=IF(B2<4,""a,b"",""c&d"")",=1<2,=1/0,=SUM(B2:B3)\n'
      : 'item,qty,price,total\nwidget,3,2.5,7.5\ngadget,4,10,40\nsum,,,47.5\n"a,b",TRUE,#DIV/0!,7\n');
  });
}
