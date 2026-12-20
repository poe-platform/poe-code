import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget } from "../packages/pdf-ast/src/memory-budget.js";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftotext/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftotextCommand } = await import("../packages/safe-bash-command-pdftotext/src/index.js");

it("extracts Arabic embedded fonts within 64 MiB and preserves failed destinations", async () => {
  const input = readFileSync(new URL("../packages/pdf-ast/src/fixtures/pdfjs-ArabicCIDTrueType.pdf", import.meta.url));
  const expected = readFileSync(new URL("../packages/pdf-ast/src/fixtures/vertical-blocks/arabic.xhtml", import.meta.url), "utf8");
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  await writeFuseFile(fs, "/output.html", new TextEncoder().encode("KEEP"));
  const command = createPdftotextCommand({ limits: { maxInputBytes: 1024 * 1024 } });
  const context = { command: "pdftotext", args: ["-bbox-layout", "/input.pdf", "/output.html"], cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() { throw new Error("unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { throw new Error(new TextDecoder().decode(bytes)); } } };
  try {
    const release = memoryBudget.reserve(64 * 1024 * 1024 - 1024);
    try {
      await expect(command.execute(context)).rejects.toThrow(/memory/i);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/output.html"))).toBe("KEEP");
      expect(memoryBudget.liveBytes).toBe(64 * 1024 * 1024 - 1024);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { release(); }
    expect((await command.execute(context)).exitCode).toBe(0);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/output.html"));
    const records = (html: string) => html.split("\n").map(line => line.trim()).filter(line => line.startsWith("<word ") || line.startsWith("<line "));
    expect(records(output)).toEqual(records(expected));
    expect(input.equals(await readFuseFile(fs, "/input.pdf"))).toBe(true);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { memoryBudget.close(); await fs.destroy(); }
});
