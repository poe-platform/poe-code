import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  for (const formulas of [false, true]) it(`${route} leaves empty CSV fields blank${formulas ? " when calculating formulas" : ""}`, async () => {
    const source = 'id,name,phone\n1,Alice,555-0100\n2,,\n3,Carol,\n,,\n,after,""\n0," ","0"\n'
      + (formulas ? '=ISBLANK(B3),=COUNTA(A3:C3),=COUNTBLANK(A3:C3)\n"=""""",=ISBLANK(A9),=COUNTA(A9)\n' : '');
    const bytes = new TextEncoder().encode(source), files = new Map([["/people.csv", bytes]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/people.csv", bytes);
    const args = ["--headless", "--convert-to", "xlsx", "/people.csv"];
    const result = await (route === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }
    }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    assert.equal(result.exitCode, 0);
    const output = route === "command" ? await readFuseFile(fs, "/people.xlsx") : files.get("/people.xlsx")!;
    const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!);
    const sheet = parseXml(xml);
    const cells = new Map(sheet.children.find(node => node.localName === "sheetData")!.children
      .flatMap(row => row.children.map(cell => [cell.attributes.find(attr => attr.localName === "r")!.value, cell] as const)));
    for (const address of ["B3", "C3", "C4", "A5", "B5", "C5", "A6", "C6"])
      assert.equal(cells.has(address), false, `${address} must be absent`);
    for (const [address, value] of [["A3", "2"], ["B4", "Carol"], ["B6", "after"], ["A7", "0"], ["B7", " "], ["C7", "0"]]) {
      const cell = cells.get(address!)!;
      assert.ok(cell, address);
      assert.equal(cell.children.find(node => node.localName === "v")?.text
        ?? cell.children.find(node => node.localName === "is")?.children[0]?.text, value);
    }
    if (formulas) {
      for (const [address, type, value] of [["A8", "b", "1"], ["B8", "n", "1"], ["C8", "n", "2"],
        ["A9", "str", ""], ["B9", "b", "0"], ["C9", "n", "1"]]) {
        const cell = cells.get(address!)!;
        assert.equal(cell.attributes.find(attr => attr.localName === "t")?.value, type, address);
        assert.equal(cell.children.find(node => node.localName === "v")?.text, value, address);
      }
    }
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/people.csv") : files.get("/people.csv"), bytes);
  });
}
