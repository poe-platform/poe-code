import { read, utils, write } from "@e965/xlsx";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

// Exercise the changed evaluator through the real command and published XLSX codec.
vi.mock("@poe-code/spreadsheet-engine", () => import(new URL("../../spreadsheet-engine/src/index.ts", import.meta.url).href));

it.each(["recalc", "set", "cancel", "limit"])("retains MAP reference values and publication guards: %s", async mode => {
  const rows = mode === "cancel" ? 1024 : 256;
  const source = utils.book_new(), sheet = utils.aoa_to_sheet([[999, null, null, null, null, 0]]);
  const range = `A1:D${rows}`;
  const formula = `_xlfn.MAP(_xlfn.SEQUENCE(${rows},4),_xlfn.SEQUENCE(${rows},4,10),_xlfn.LAMBDA(_xlpm.x,_xlpm.y,_xlpm.x+_xlpm.y+$F$1${mode === "cancel" ? "+RAND()" : ""}))`;
  utils.sheet_set_array_formula(sheet, range, formula);
  utils.book_append_sheet(source, sheet, "S");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const keep = new TextEncoder().encode("KEEP-EXACT"), reason = new Error("cancel MAP");
  await writeFuseFile(fs, "/input.xlsx", input);
  await writeFuseFile(fs, "/output.xlsx", keep);
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined, draws = 0;
  try {
    const command = createSsconvertCommand({ formats: [xlsxFormat],
      limits: { workbookWork: mode === "limit" ? 100 : 10000000 },
      random: { next() {
        if (++draws === 1) timer = setTimeout(() => controller.abort(reason), 0);
        return 0.5;
      } }
    });
    const running = command.execute({ command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments([...(mode === "set" ? ["--set", "F1=1"] : ["--recalc"]), "input.xlsx", "output.xlsx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(close) { cleanups.push(close); }
    });
    if (mode === "cancel") {
      await expect(running).rejects.toBe(reason);
      expect(draws).toBeGreaterThan(0);
      expect(draws).toBeLessThan(rows * 4);
      expect(await readFuseFile(fs, "/output.xlsx")).toEqual(keep);
    } else if (mode === "limit") {
      expect((await running).exitCode).not.toBe(0);
      expect(errors.join("")).toContain("work limit exceeded");
      expect(await readFuseFile(fs, "/output.xlsx")).toEqual(keep);
    } else {
      expect((await running).exitCode, errors.join("")).toBe(0);
      const saved = read(await readFuseFile(fs, "/output.xlsx"), { xlfn: true }).Sheets.S!;
      expect(saved.A1).toMatchObject({ f: formula, F: range });
      for (let row = 0; row < rows; row++) for (let column = 0; column < 4; column++)
        expect(saved[utils.encode_cell({ r: row, c: column })]).toMatchObject({
          t: "n", v: 2 * (row * 4 + column) + 11 + (mode === "set" ? 1 : 0), F: range
        });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    clearTimeout(timer);
    for (const close of cleanups.reverse()) await close();
    await fs.destroy?.();
  }
});
