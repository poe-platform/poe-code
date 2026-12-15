import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodePng, dictSet } from "../packages/pdf-ast/src/index.js";

const commandUrl = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");

function fixture(mode: string) {
  const doc = PdfDocument.create(), page = doc.addPage([64, 64]);
  const blend = mode === "empty" ? [] : [cosName("UnknownMode"), ...(mode === "malformed" ? [cosNumber(1)] : [])];
  dictSet(page.pageDict, "Resources", cosDict({
    ExtGState: cosDict({ Multiply: cosDict({ BM: cosName("Multiply") }), Fallback: cosDict({ BM: cosArray(blend) }) }),
    XObject: cosDict({ Bad: doc.cos.allocateObject(cosStream(Uint8Array.of(0), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1),
      ColorSpace: cosName("Unsupported"), BitsPerComponent: cosNumber(8),
    }) })) }),
  }));
  page.setRawContentStream(`0.2509803922 0.5019607843 0.7529411765 rg 0 0 64 64 re f
    /Multiply gs /Fallback gs 0.7529411765 0.2509803922 0.5019607843 rg 16 16 32 32 re f
    ${mode === "unsupported-image" ? "/Bad Do" : ""}`);
  return doc.save();
}

// Independent Poppler solid-color result, including the entire background and overlay.
const expected = Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => {
  const x = Math.floor(i / 4) % 64, y = Math.floor(i / 256);
  return (x >= 16 && x < 48 && y >= 16 && y < 48 ? [192, 64, 128, 255] : [64, 128, 192, 255])[i % 4]!;
});
const args = ["-png", "-singlefile", "-r", "72", "/input.pdf", "/out"];

for (const [command, create, asyncRun, syncRun] of [
  ["pdftoppm", createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync],
  ["pdftocairo", createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync],
] as const) for (const mode of ["unknown", "empty", "malformed", "unsupported-image"]) {
  const error = mode === "malformed" ? { code: "E_PARSE", message: "Invalid PDF blend mode" }
    : mode === "unsupported-image" ? { code: "E_CAPABILITY", message: "Unsupported image color space: Unsupported" } : undefined;

  it(`${command} async/sync handles ${mode} blend arrays without changing input or failed output`, async () => {
    const input = fixture(mode), sentinel = Uint8Array.of(1, 2, 3);
    for (const run of [asyncRun, syncRun]) {
      const files = new Map([["/input.pdf", input.slice()], ["/out.png", sentinel]]);
      if (error) {
        await expect(async () => await run(args, files)).rejects.toMatchObject(error);
        expect(files.get("/out.png")).toEqual(sentinel);
      } else {
        expect((await run(args, files)).exitCode).toBe(0);
        const bitmap = decodePng(files.get("/out.png")!);
        expect([bitmap.width, bitmap.height]).toEqual([64, 64]);
        expect(bitmap.data).toEqual(expected);
      }
      expect(files.get("/input.pdf")).toEqual(input);
      expect([...files.keys()]).toEqual(["/input.pdf", "/out.png"]);
    }
  });

  it(`${command} retained handles ${mode} blend arrays and releases files and directories`, async () => {
    const input = fixture(mode), sentinel = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/out.png", sentinel);
    const files = new Set<unknown>(), directories = new Set<unknown>();
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
        const handle = await target.open(...args); files.add(handle); return handle;
      };
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
        const entry = await target.createAnonymous!(...args); files.add(entry.fh); return entry;
      };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
        await target.release(...args); files.delete(args[1]);
      };
      if (key === "opendir") return async (...args: Parameters<FuseFileSystem["opendir"]>) => {
        const handle = await target.opendir(...args); directories.add(handle); return handle;
      };
      if (key === "releasedir") return async (...args: Parameters<FuseFileSystem["releasedir"]>) => {
        await target.releasedir(...args); directories.delete(args[1]);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const carrier = createCommandArguments(args);
    try {
      const work = create().execute({ command, args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      if (error) {
        await expect(work).rejects.toMatchObject(error);
        expect(await readFuseFile(fs, "/out.png")).toEqual(sentinel);
      } else {
        expect((await work).exitCode).toBe(0);
        const bitmap = decodePng(await readFuseFile(fs, "/out.png"));
        expect([bitmap.width, bitmap.height]).toEqual([64, 64]);
        expect(bitmap.data).toEqual(expected);
      }
      expect(files.size).toBe(0);
      expect(directories.size).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    } finally { await fs.destroy(); }
  });
}
