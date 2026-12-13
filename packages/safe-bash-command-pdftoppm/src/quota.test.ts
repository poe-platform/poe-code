import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createPdftoppmCommand } from "./index.js";

async function fixture(quiet = false, maxBytes = 8 * 1024 * 1024) {
  const fs = createMemoryFuseFileSystem();
  const doc = PdfDocument.create();
  // Incompressible pixels force real output staging even when decoded metadata
  // and compressed PNG scratch fit their bounded resident windows.
  let seed = 1;
  const pixels = Uint8Array.from({ length: 64 * 64 * 3 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  doc.addPage([64, 64]).drawImage(doc.embedRgbImage(64, 64, pixels), { x: 0, y: 0, width: 64, height: 64 });
  await writeFuseFile(fs, "/source.pdf", doc.save());
  const quota = createQuotaFuseFileSystem(fs, { maxBytes });
  const anonymous = new Set<FuseFileHandle>();
  let created = 0, published = 0, stderr = "";
  const tracked = new Proxy(quota, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await target.createAnonymous!(...args);
      anonymous.add(entry.fh); created++;
      return entry;
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await target.release(...args);
      anonymous.delete(args[1]);
    };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const entry = await target.publish!(...args); published++; return entry;
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const argumentValues = createCommandArguments([...(quiet ? ["-q"] : []), "-png", "-singlefile", "-r", "72", "/source.pdf", "/render"]);
  const controller = new AbortController();
  return {
    fs, anonymous, controller, counts: () => ({ created, published }), stderr: () => stderr,
    context: {
      command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: tracked,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write() { throw new Error("Unexpected stdout"); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }
  };
}

for (const quiet of [false, true]) test(`diagnoses real staging quota exhaustion and closes anonymous files (quiet=${quiet})`, async () => {
  const f = await fixture(quiet, 16 * 1024);
  expect(await createPdftoppmCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stderr()).toBe(quiet ? "" : "I/O Error: ENOSPC: Filesystem quota exceeded (16384 bytes)\n");
  expect(f.counts().created).toBeGreaterThan(0);
  expect(f.counts().published).toBe(0);
  expect(f.anonymous.size).toBe(0);
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
  await expect(statFusePath(f.fs, "/render.png")).rejects.toMatchObject({ code: "ENOENT" });
});

for (const quiet of [false, true]) for (const existing of [false, true]) test(`diagnoses publication quota exhaustion atomically (quiet=${quiet}, existing=${existing})`, async () => {
  const f = await fixture(quiet);
  const previous = new TextEncoder().encode("previous image");
  if (existing) await writeFuseFile(f.fs, "/render.png", previous);
  // Staging has sufficient space; the destination filesystem rejects growth.
  const destination = createQuotaFuseFileSystem(f.fs, { maxBytes: 1 });
  let attempted = 0;
  f.context.fs.publish = (...args) => { attempted++; return destination.publish!(...args); };
  expect(await createPdftoppmCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stderr()).toBe(quiet ? "" : "I/O Error: ENOSPC: Filesystem quota exceeded (1 bytes)\n");
  expect(attempted).toBe(1);
  expect(f.anonymous.size).toBe(0);
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
  if (existing) expect(await readFuseFile(f.fs, "/render.png")).toEqual(previous);
  else await expect(statFusePath(f.fs, "/render.png")).rejects.toMatchObject({ code: "ENOENT" });
});

test("renders successfully with sufficient caller quota and closes anonymous files", async () => {
  const f = await fixture();
  expect(await createPdftoppmCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(f.stderr()).toBe("");
  expect(f.counts().created).toBeGreaterThan(0);
  expect(f.counts().published).toBe(1);
  expect(f.anonymous.size).toBe(0);
  expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
  expect(decodePng(await readFuseFile(f.fs, "/render.png"))).toMatchObject({ width: 64, height: 64 });
});

for (const phase of ["staging", "publication"]) for (const cancelled of [false, true]) test(`preserves ${cancelled ? "cancellation" : "unexpected error"} identity during ${phase}`, async () => {
  const f = await fixture();
  const reason = Object.assign(new Error("render interrupted"), { code: cancelled ? "ENOSPC" : "E_RENDER" });
  const fail = async () => { if (cancelled) f.controller.abort(reason); throw reason; };
  if (phase === "staging") f.context.fs.createAnonymous = fail;
  else f.context.fs.publish = fail;
  await expect(createPdftoppmCommand().execute(f.context)).rejects.toBe(reason);
  expect(f.stderr()).toBe("");
  expect(f.anonymous.size).toBe(0);
  await expect(statFusePath(f.fs, "/render.png")).rejects.toMatchObject({ code: "ENOENT" });
});

for (const code of ["EIO", "EACCES", "ECANCELED", "EINTR"]) test(`classifies staging ${code} without hiding cancellation`, async () => {
  const f = await fixture();
  const reason = Object.assign(new Error("scratch unavailable"), { code });
  f.context.fs.createAnonymous = async () => { throw reason; };
  const result = createPdftoppmCommand().execute(f.context);
  if (code === "ECANCELED" || code === "EINTR") {
    await expect(result).rejects.toBe(reason);
    expect(f.stderr()).toBe("");
  } else {
    expect(await result).toEqual({ exitCode: 1 });
    expect(f.stderr()).toBe(`I/O Error: ${code}: scratch unavailable\n`);
  }
  expect(f.anonymous.size).toBe(0);
});
