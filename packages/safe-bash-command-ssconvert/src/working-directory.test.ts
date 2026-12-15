import { utils, write } from "@e965/xlsx";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { csvFormat } from "./formats/csv.js";

const rows = Array.from({ length: 128 }, (_, row) => [row, `row-${row}`, row * 3]);
const book = utils.book_new();
utils.book_append_sheet(book, utils.aoa_to_sheet(rows), "Data");
const input = new Uint8Array(write(book, { type: "buffer", bookType: "xlsx", compression: true, ignoreEC: false }));
const expected = rows.map(row => row.join(",") + "\n").join("");

it.each([
  { cwd: "/", tmpdir: "/scratch", directory: undefined },
  { cwd: "/work", tmpdir: "../scratch", directory: undefined },
  { cwd: "/scratch", tmpdir: undefined, directory: undefined },
  { cwd: "/scratch", tmpdir: "", directory: undefined },
  { cwd: "/", tmpdir: "/scratch", directory: "/working" }
])("spills imported XLSX pages to the selected working directory: %j", async ({ cwd, tmpdir, directory }) => {
  const root = createMemoryFuseFileSystem(), scratch = createMemoryFuseFileSystem(), working = createMemoryFuseFileSystem();
  delete root.createAnonymous;
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/scratch", core: scratch, readOnly: false },
    { path: "/working", core: working, readOnly: false }
  ]);
  await mkdirFusePath(root, "/work");
  await writeFuseFile(root, "/input.xlsx", input);
  await writeFuseFile(scratch, "/output.csv", new TextEncoder().encode("sentinel"));
  const stores = [scratch, working].map(core => ({ core,
    opened: vi.spyOn(core, "createAnonymous"), writes: vi.spyOn(core, "write")
  }));
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat],
      workingFiles: { cacheBytes: 16384, ...(directory === undefined ? {} : { directory }) }
    }).execute({ command: "ssconvert", ...createCommandArguments(["/input.xlsx", "/scratch/output.csv"]),
      cwd, env: { PWD: "/wrong", ...(tmpdir === undefined ? {} : { TMPDIR: tmpdir }) }, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(close) { cleanups.push(close); }
    });
    expect(result, errors.join("")).toMatchObject({ exitCode: 0 });
    expect(errors).toEqual([]);
    expect(new TextDecoder().decode(await readFuseFile(scratch, "/output.csv"))).toBe(expected);
    expect(await readFuseFile(root, "/input.xlsx")).toEqual(input);
    const selected = stores[directory === undefined ? 0 : 1]!;
    expect(selected.opened).toHaveBeenCalled();
    expect(selected.writes.mock.calls.reduce((size, call) => size + call[3].length, 0)).toBeGreaterThan(16384);
    if (directory === undefined) expect(stores[1]!.opened).not.toHaveBeenCalled();
    for (const { core, opened } of stores) for (const result of opened.mock.results) {
      const handle = await result.value;
      await expect(core.read(handle.ino, handle.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    }
    expect((await readFuseDirectory(scratch, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["output.csv"]);
    expect(await readFuseDirectory(working, "/")).toEqual([]);
  } finally {
    for (const close of cleanups.reverse()) await close();
    await fs.destroy(); await root.destroy(); await scratch.destroy(); await working.destroy();
  }
});
