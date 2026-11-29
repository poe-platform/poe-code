import { Volume } from "memfs";
import { expect, it } from "vitest";
import { htmlFormat } from "@poe-code/spreadsheet-format-html";
import { createEngine, csvFormat, runCommand, xlsxFormat } from "./index.js";

it.each([
  ["csv", 'a,-$3\nb,"-$1,250.75"\ncontrol,$3\n'],
  ["html", '<table><tr><td>a</td><td>-$3</td></tr><tr><td>b</td><td>-$1,250.75</td></tr><tr><td>control</td><td>$3</td></tr></table>']
])("roundtrips signed dollar numbers from %s through XLSX", async (extension, input) => {
  const path = `/refunds.${extension}`;
  const volume = Volume.fromJSON({ [path]: input });
  const engine = createEngine({ formats: [csvFormat, htmlFormat, xlsxFormat],
    environment: { env: {}, locale: "C", timezone: "UTC" }, filesystem: {
      async read(uri) { return [new Uint8Array(volume.readFileSync(uri) as Uint8Array)]; },
      async write(uri, bytes) { volume.writeFileSync(uri, bytes); }
    } });
  const operation = { signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    expect((await runCommand([path, "/refunds.xlsx"], engine, operation)).exitCode).toBe(0);
    const workbook = await engine.readWorkbook({ kind: "resource", uri: "/refunds.xlsx" }, {}, operation);
    expect(workbook.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
      .toEqual([-3, -1250.75, 3].map(value => ({ kind: "number", value })));
    expect((await runCommand(["/refunds.xlsx", "/back.csv"], engine, operation)).exitCode).toBe(0);
    expect(volume.readFileSync("/back.csv", "utf8")).toBe("a,-3\nb,-1250.75\ncontrol,3\n");
  } finally { await engine.dispose(); }
});
