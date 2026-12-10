import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice 8d2c7f9d/chart2/qa/extras/data/xlsx/secondary_axis_title_default_rotation.xlsx.
const original = new Uint8Array(readFileSync(new URL("./fixtures/secondary-axis.xlsx", import.meta.url)));
for (const route of ["command", "async", "sync"]) for (const control of ["original", "primary", "no-drawing"]) for (const changed of [false, true]) for (const existing of [false, true]) {
  test(`HTML worksheet drawings (${route}, ${control}, changed=${changed}, existing=${existing})`, async () => {
    const entries = readZipArchiveEntries(original), encoder = new TextEncoder(), decoder = new TextDecoder();
    const sheetPath = "xl/worksheets/sheet1.xml";
    let sheet = decoder.decode(entries.get(sheetPath));
    if (changed) sheet = sheet.replace('<c r="D5"><v>2</v></c>', '<c r="D5"><v>29</v></c>');
    if (control === "no-drawing") sheet = sheet.replace('<drawing r:id="rId1"/>', "");
    entries.set(sheetPath, encoder.encode(sheet));
    if (control === "primary") {
      const path = "xl/charts/chart1.xml", chart = decoder.decode(entries.get(path));
      const start = chart.indexOf("<c:lineChart>", chart.indexOf("</c:lineChart>") + 1);
      assert.ok(start > 0);
      entries.set(path, encoder.encode(chart.slice(0, start) + chart.slice(chart.indexOf("</c:lineChart>", start) + "</c:lineChart>".length)));
    }
    const input = control === "original" && !changed ? original : createStoredZipArchive(Object.fromEntries(entries));
    const path = "/out/input.html", previous = encoder.encode("existing output");
    const files = new Map<string, Uint8Array>([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    await mkdirFusePath(fs, "/out");
    if (existing) { files.set(path, previous); await writeFuseFile(fs, path, previous); }
    const args = ["--headless", "--convert-to", "html", "--outdir", "/out", "/input.xlsx"];
    let stderr = "", stdout = "";
    const result = route === "command" ? await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
    }) : await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    const error = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, control === "no-drawing" ? 0 : 1, error);
    if (control === "no-drawing") {
      assert.equal(error, "");
      const html = decoder.decode(route === "command" ? await readFuseFile(fs, path) : files.get(path)).replaceAll(";text-align:right", "");
      for (const number of [1, 2, 3]) {
        assert.ok(html.includes(`href="#sheet-${number}">Sheet${number}</a>`));
        assert.ok(html.includes(`id="sheet-${number}"`));
      }
      for (const row of [["col1", "col2", "col3"], ["1", changed ? "29" : "2", "2"], ["2", "3", "3"], ["3", "4", "4"], ["4", "5", "5"]])
        assert.ok(html.includes(row.map(value => `<td style="color:#000000;font-size:11pt;font-family:&quot;Calibri&quot;">${value}</td>`).join("")), html);
      assert.ok(!html.includes("<img") && !html.includes("<svg"));
    } else {
      assert.ok(error.includes("Unsupported worksheet drawing") && error.includes("HTML"), error);
      assert.equal("stdout" in result ? result.stdout : stdout, "");
      if (route === "command") {
        if (existing) assert.deepEqual(await readFuseFile(fs, path), previous);
        else await assert.rejects(readFuseFile(fs, path));
        assert.deepEqual((await readFuseDirectory(fs, "/out")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), existing ? [{ name: "input.html", type: "file" }] : []);
      } else {
        assert.deepEqual(files.get(path), existing ? previous : undefined);
        assert.deepEqual([...files.keys()], existing ? ["/input.xlsx", path] : ["/input.xlsx"]);
      }
    }
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
  });
}
