import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { retainedRotations } from "./retained-rotate.js";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

// Keep spill and failure coverage independent of the production cache budget.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], capacity?: number) {
      super(context, capacity ?? 2);
    }
  } };
});

it.each([[], ["1-endeast"], ["end-1left"], ["1-endevenright"], ["1-endeastodd"], ["1right", "1right"], ["1right", "1north"], ["Bendwest"], ["r2south"], ["garbagenorth"]].map(ranges => ({ ranges })))("streams rotation $ranges with exact legacy bytes", async ({ ranges }) => {
  const doc = PdfDocument.create(); for (let i = 0; i < 5; i++) { const page = doc.addPage(); page.drawText(`Page ${i}`, { x: 10, y: 20 }); page.setRotation(([0, 90, 180, 270] as const)[i % 4]!); }
  const other = PdfDocument.create(); other.addPage(); other.addPage();
  const input = doc.save(), secondary = other.save(), args = ["A=in.pdf", "B=other.pdf", "rotate", ...ranges, "output", "out.pdf"];
  const files = new Map([["in.pdf", input], ["other.pdf", secondary]]), expected = await runPdftkCli(args, files);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/other.pdf", secondary);
  const guarded = new Proxy(fs, { get(owner, key) { if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file I/O forbidden"); }; const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value; } });
  const carrier = createCommandArguments(args); let stderr = "";
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode).toBe(expected.exitCode);
  expect(stderr).toBe(expected.stderr);
  if (expected.exitCode === 0) expect(await readFuseFile(fs, "/out.pdf")).toEqual(files.get("out.pdf"));
  else expect(await readFuseDirectory(fs, "/")).not.toContain("out.pdf");
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([2048, 4096])("stages %i rotations with bounded caller writes and last-selection wins", async pageCount => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let writes = 0, outstanding = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file I/O forbidden"); };
    if (key === "write") return async (...nativeArgs: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          expect(outstanding).toBe(0); outstanding += nativeArgs[3].byteLength; expect(nativeArgs[3].buffer.byteLength).toBeLessThanOrEqual(65536); writes++;
          try { await Promise.resolve(); return await owner.write!(...nativeArgs); } finally { outstanding -= nativeArgs[3].byteLength; }
        };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  let count = 0;
  for await (const rotation of retainedRotations(["1-endright", "1-endevenwest"], new Map([["", { pageCount }]]), "", pageCount, { fs: guarded, directory: "/scratch" }, new AbortController().signal)) {
    expect(rotation).toEqual({ pageIndex: count, degrees: count % 2 ? 270 : 90, relative: count % 2 === 0 }); count++; await Promise.resolve();
  }
  expect(count).toBe(pageCount); expect(writes).toBeGreaterThan(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["cancel", "return", "write"])("closes rotation backing after %s", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("rotation failure");
  const guarded = new Proxy(fs, { get(owner, key) {
    if (mode === "write" && key === "write") return async () => { throw reason; };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const rotations = retainedRotations(["1-endright"], new Map([["", { pageCount: 10000 }]]), "", 10000, { fs: guarded, directory: "/scratch" }, controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (mode === "cancel") timer = setTimeout(() => controller.abort(reason), 0);
    if (mode === "return") { expect((await rotations.next()).done).toBe(false); await rotations.return(); }
    else await expect(rotations.next()).rejects.toBe(reason);
  } finally { clearTimeout(timer); await rotations.return(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
