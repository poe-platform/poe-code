import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { ssconvertCommands } from "./command.js";

vi.hoisted(() => vi.resetModules());
vi.mock("@poe-code/spreadsheet-format-xlsx", () => import(new URL("../../spreadsheet-format-xlsx/src/index.ts", import.meta.url).href));
vi.mock("../../spreadsheet-format-xlsx/src/xlsx.js", () => import(new URL("../../xlsx-ast/src/xlsx.ts", import.meta.url).href));

it.each([0, 1, 26])("exports SYLK with %i formatted columns within small cell and scratch budgets", async columns => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(["ID;PQA;N;E", "P;P0.00", ...Array.from({ length: columns }, (_, i) => `F;P0;C${i + 1}`), "C;Y1;X1;K12", "E", ""].join("\r\n"));
  await writeFuseFile(fs, "/input.slk", input);
  const cleanups: (() => void | Promise<void>)[] = [];
  const commands = new CommandRegistry();
  ssconvertCommands({ limits: { cells: 100, workbookWork: 100000 } }).setup({ commands, use() {}, registerFileSystem() {} });
  const command = commands.get("ssconvert")!;
  let highWater = 0, writeBytes = 0, errors = "";
  const write = fs.write!.bind(fs);
  const spy = vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    highWater = Math.max(highWater, Number(args[2]) + args[3].length); writeBytes += args[3].length;
    return write(...args);
  });
  try {
    const result = await command.execute({ command: "ssconvert", ...createCommandArguments(["--recalc", "/input.slk", "/output.xlsx"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } }, registerCleanup(close) { cleanups.push(close); } });
    expect(result.exitCode, errors).toBe(0);
    const output = await readFuseFile(fs, "/output.xlsx");
    const entries = readZipArchiveEntries(output);
    const sheet = entries.get("xl/worksheets/sheet1.xml")!;
    const root = parseXml(new TextDecoder().decode(sheet));
    const rows = root.children.find(n => n.localName === "sheetData")!.children;
    expect(rows).toHaveLength(1); expect(rows[0]!.children).toHaveLength(1);
    expect(rows[0]!.children[0]!.children.find(n => n.localName === "v")!.text).toBe("12");
    const cols = root.children.find(n => n.localName === "cols")?.children ?? [];
    expect(cols).toHaveLength(columns ? 1 : 0);
    if (columns) expect(Object.fromEntries(cols[0]!.attributes.map(a => [a.localName, a.value])))
      .toMatchObject({ min: "1", max: String(columns), style: "1" });
    if (columns) {
      const styles = parseXml(new TextDecoder().decode(entries.get("xl/styles.xml")!));
      const xf = styles.children.find(n => n.localName === "cellXfs")!.children[1]!;
      expect(xf.attributes.find(a => a.localName === "numFmtId")?.value).toBe("2"); // Native XLSX 0.00.
    }
    expect(sheet.length).toBeLessThan(2000); expect(output.length).toBeLessThan(10000);
    expect(highWater).toBeLessThan(256 * 1024); expect(writeBytes).toBeLessThan(512 * 1024);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.slk", "output.xlsx"]);
  } finally { spy.mockRestore(); for (const close of cleanups.reverse()) await close(); await fs.destroy?.(); }
});

it.each(["abort", "write", "budget"])("preserves the destination and cleans scratch on SYLK export %s", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("SYLK export deadline");
  const input = new TextEncoder().encode("ID;PQA;N;E\r\nP;P0.00\r\nF;P0;C1\r\nC;Y1;X1;K12\r\nE\r\n");
  const seed = new TextEncoder().encode("existing destination");
  await writeFuseFile(fs, "/input.slk", input); await writeFuseFile(fs, "/output.xlsx", seed);
  const cleanups: (() => void | Promise<void>)[] = [], commands = new CommandRegistry();
  ssconvertCommands({ limits: { cells: 100, ...(mode === "budget" ? { outputBytes: 100 } : {}) } })
    .setup({ commands, use() {}, registerFileSystem() {} });
  let fired = false;
  const write = fs.write!.bind(fs);
  const spy = vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    if (!fired && mode !== "budget") {
      fired = true;
      if (mode === "abort") controller.abort(reason);
      else throw new Error("injected scratch write failure");
    }
    return write(...args);
  });
  try {
    const pending = commands.get("ssconvert")!.execute({ command: "ssconvert", ...createCommandArguments(["--recalc", "/input.slk", "/output.xlsx"]),
      cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      registerCleanup(close) { cleanups.push(close); } });
    if (mode === "abort") await expect(pending).rejects.toBe(reason);
    else if (mode === "write") await expect(pending).rejects.toThrow("injected scratch write failure");
    else expect((await pending).exitCode).not.toBe(0);
    if (mode !== "budget") expect(fired).toBe(true);
    expect(await readFuseFile(fs, "/input.slk")).toEqual(input);
    expect(await readFuseFile(fs, "/output.xlsx")).toEqual(seed);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.slk", "output.xlsx"]);
  } finally { spy.mockRestore(); for (const close of cleanups.reverse()) await close(); await fs.destroy?.(); }
});
