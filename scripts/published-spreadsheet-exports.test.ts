import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { createMemoryFuseFileSystem, mkdirFusePath } from "@poe-platform/safe-fs/core";
import ts from "typescript";
import { expect, it } from "vitest";
import { publishedExportFiles } from "./published-package-exports.mjs";

it("composes the root's neutral spreadsheet core and CSV provider without losing failure bytes", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const routes = ["./ssconvert/core", "./ssconvert/formats/csv", "./safe-bash/spreadsheet-ast"];
  const owners = [
    { dir: "safe-bash", name: "@poe-platform/safe-bash" },
    { dir: "spreadsheet-engine", name: "@poe-code/spreadsheet-engine" },
    { dir: "spreadsheet-ast", name: "@poe-code/spreadsheet-ast" },
    { dir: "safe-bash-command-ssconvert", name: "safe-bash-command-ssconvert" }
  ].map(owner => ({
    ...owner,
    pkg: JSON.parse(readFileSync(findPackageJSON(owner.name, import.meta.url)!, "utf8"))
  }));
  const files = publishedExportFiles({ exports: Object.fromEntries(routes.map(route => [route, manifest.exports[route]])) }, owners);
  const [core, csv, ast] = await Promise.all(routes.map(async route => {
    const filename = manifest.exports[route].import.slice(2);
    const source = ts.createSourceFile(filename, files.get(filename)!, ts.ScriptTarget.Latest, true);
    const declaration = source.statements[0];
    if (!declaration || !ts.isExportDeclaration(declaration) || !declaration.moduleSpecifier || !ts.isStringLiteral(declaration.moduleSpecifier)) {
      throw new Error("Root spreadsheet route is not a published forwarder: " + route);
    }
    return import(declaration.moduleSpecifier.text);
  }));
  expect(Object.keys(core)).toEqual([
    "DEFAULT_SHEET_SIZE", "MAX_SHEET_SIZE", "SsconvertError", "createEngine", "createRegistry", "createResourceIO",
    "defaultSsconvertLimits", "expandAxes", "formatA1", "getCell", "getCellsExtent", "isSsconvertError", "parseA1",
    "resolveName", "snapshotWorkbook", "updateWorkbook", "validSheetSize"
  ]);
  expect(core.SsconvertError).toBe(ast.SsconvertError);
  const neutral = core.createEngine();
  try {
    expect(neutral.listServices("read")).toEqual([]);
    expect(neutral.listServices("write")).toEqual([]);
  } finally { await neutral.dispose(); }

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  let output = "keep";
  const engine = core.createEngine({
    formats: [csv.csvFormat],
    workingFiles: { fs, directory: "/work" },
    filesystem: {
      async read() { return []; },
      async write(_uri: string, bytes: Uint8Array) { output = new TextDecoder().decode(bytes); }
    }
  });
  const operation = { signal: new AbortController().signal };
  try {
    const workbook = await engine.adoptWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "proof" } }
    ] }] }, operation);
    await expect(engine.writeWorkbook(workbook, { kind: "resource", uri: "/output" }, {
      exportType: "Gnumeric_stf:stf_assistant", exportOptions: ["charset=bogus"]
    }, operation)).rejects.toThrow("Error while trying to export file as text");
    expect(output).toBe("proof\n");
  } finally {
    await engine.dispose();
    await fs.destroy();
  }
});
