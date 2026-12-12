import { readFile } from "node:fs/promises";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { describe, expect, it, vi } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { csvFormat } from "./formats/csv.js";

// Exercise the current engine through the public command, keeping codec dependencies pinned.
vi.mock("@poe-code/spreadsheet-engine", () => vi.importActual("../../spreadsheet-engine/src/index.ts"));

// Gnumeric 1.12.62 exact output for TEXT(-0.125,"?/?;(?/?)") and the retained report.
describe.each(["negative", "positive"])("%s fraction section", sign => {
  it.each([false, true])("exports parenthesized TEXT fractions atomically (limited: %s)", async limited => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/fraction-parentheses${sign === "positive" ? "-positive" : ""}.xlsx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    await writeFuseFile(fs, "/output.csv", new TextEncoder().encode("KEEP"));
    const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    try {
      const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat],
        ...(limited ? { limits: { outputBytes: 4 } } : {})
      }).execute({
        command: "ssconvert", cwd: "/", env: { LC_ALL: "C" }, fs,
        ...createCommandArguments(["-T", "Gnumeric_stf:stf_assistant", "-O",
          "format=preserve quoting-mode=always", "input.xlsx", "output.csv"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(limited ? 1 : 0);
      if (limited) expect(errors.join("")).toContain("limit exceeded");
      else expect(errors).toEqual([]);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/output.csv"))).toBe(limited ? "KEEP"
        : `"${sign === "positive" ? "1/8" : "(1/8)"}"\n"Fraction on shop order","1/8"\n"Units requested","10"\n"Inventory control","10"\n`);
      expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
  });
});
