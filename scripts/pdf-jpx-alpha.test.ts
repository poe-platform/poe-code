import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { decodePng, PdfDocument, cosNumber, cosName, dictGet, dictSet } from "../packages/pdf-ast/src/index.js";
import { PdfRetainedJpx } from "../packages/pdf-ast/src/extract/retained-jpx.js";
// Keep the command and cancellation spy on the same producer implementation.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftoppmCommand, createPdftocairoCommand } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");
const { createCommandArguments }: typeof import("safe-bash-contracts/command") = await import(
  join(dirname(findPackageJSON("safe-bash-contracts", new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url))!), "dist/command.js"));

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/jpx-alpha/${name}`, import.meta.url)));

async function render(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  const guard = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/alpha-1.png", guard);
  const controller = new AbortController();
  let published = 0;
  const anonymous = new Set<FuseFileHandle>();
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const file = await target.createAnonymous!(...args); anonymous.add(file.fh); return file;
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await target.release(...args); anonymous.delete(args[1]);
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      expect(args[3]).toBeLessThanOrEqual(65536);
      return target.read(...args);
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      expect(args[3].length).toBeLessThanOrEqual(65536);
      return target.write!(...args);
    };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      published++;
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const carrier = createCommandArguments(["-png", "-r", "72", "input.pdf", "alpha"]);
  const context = { command: "pdftoppm", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" },
    fs: guarded, signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } };
  return { fs, guard, context, controller, anonymous, published: () => published };
}

it.each(["jpx-alpha.pdf", "jpx-alpha-no-color.pdf", "jpx-alpha-codestream.pdf", "jpx-alpha-flate-control.pdf"])("composites embedded alpha through pdftoppm: %s", async name => {
  const f = await render(fixture(name));
  expect((await createPdftoppmCommand().execute(f.context)).exitCode).toBe(0);
  const actual = decodePng(await readFuseFile(f.fs, "/alpha-1.png"));
  // Match Poppler's sampling using a separately encoded RGB + SMask control.
  // Poppler's JPX-alpha output is not a correct opacity reference.
  const expected = decodePng(fixture("flate-reference.png"));
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  let maximum = 0;
  for (let i = 0; i < actual.data.length; i++) maximum = Math.max(maximum, Math.abs(actual.data[i]! - expected.data[i]!));
  expect(maximum).toBeLessThanOrEqual(2);
  expect(f.published()).toBe(1);
  expect(f.anonymous.size).toBe(0);
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
});


it.each(["rgb", "gray16"])("preserves opaque JPX %s pixels", async name => {
  const f = await render(fixture(`jpx-${name}.pdf`));
  expect((await createPdftoppmCommand().execute(f.context)).exitCode).toBe(0);
  const actual = decodePng(await readFuseFile(f.fs, "/alpha-1.png"));
  const expected = decodePng(fixture(`${name}-reference.png`));
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  let maximum = 0;
  for (let i = 0; i < actual.data.length; i++) maximum = Math.max(maximum, Math.abs(actual.data[i]! - expected.data[i]!));
  expect(maximum).toBeLessThanOrEqual(1);
  expect(f.anonymous.size).toBe(0);
});

it("matches independent MuPDF alpha pixels through pdftocairo", async () => {
  const f = await render(fixture("jpx-alpha.pdf"));
  expect((await createPdftocairoCommand().execute({ ...f.context, command: "pdftocairo" })).exitCode).toBe(0);
  const actual = decodePng(await readFuseFile(f.fs, "/alpha-1.png"));
  const expected = decodePng(fixture("reference.png"));
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  // The shared rasterizer paints an extra right/bottom endpoint. Compare the
  // complete 193x129 source footprint without those renderer-specific borders.
  let maximum = 0;
  for (let y = 4; y < 133; y++) for (let x = 4; x < 197; x++) for (let c = 0; c < 4; c++) {
    const at = (y * actual.width + x) * 4 + c;
    maximum = Math.max(maximum, Math.abs(actual.data[at]! - expected.data[at]!));
  }
  expect(maximum).toBeLessThanOrEqual(2);
  expect(f.anonymous.size).toBe(0);
});

it.each(["mode", "components", "cancel"])("preserves existing output and releases JPX staging on %s rejection", async failure => {
  let input = fixture("jpx-alpha.pdf");
  if (failure !== "cancel") {
    const doc = PdfDocument.load(input), page = doc.getPage(0);
    const resources = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
    const objects = doc.cos.resolveDict(dictGet(resources, "XObject"))!;
    const image = doc.cos.resolve(dictGet(objects, "Im0")!)!;
    if (image.kind !== "stream") throw new Error("Expected image stream");
    dictSet(image.dict, failure === "mode" ? "SMaskInData" : "ColorSpace", failure === "mode" ? cosNumber(2) : cosName("DeviceGray"));
    input = doc.save();
  }
  const f = await render(input), reason = new Error("cancel JPX rows");
  const rows = PdfRetainedJpx.prototype.rows;
  let decoded = 0;
  const spy = failure === "cancel" ? vi.spyOn(PdfRetainedJpx.prototype, "rows").mockImplementation(async function* (this: PdfRetainedJpx, preserveCmyk) {
    for await (const row of rows.call(this, preserveCmyk)) {
      decoded++;
      f.controller.abort(reason);
      yield row;
    }
  }) : undefined;
  try {
    const work = createPdftoppmCommand().execute(f.context);
    if (failure === "cancel") { await expect(work).rejects.toBe(reason); expect(decoded).toBe(1); }
    else await expect(work).rejects.toThrow(failure === "mode" ? "Unsupported JPEG 2000 SMaskInData 2" : "color component mismatch");
    expect(f.published()).toBe(0);
    expect(await readFuseFile(f.fs, "/alpha-1.png")).toEqual(f.guard);
    expect(await readFuseFile(f.fs, "/input.pdf")).toEqual(input);
    expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
    expect(f.anonymous.size).toBe(0);
  } finally { spy?.mockRestore(); }
});
