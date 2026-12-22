import assert from "node:assert/strict";
import * as module from "node:module";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import type { Direction } from "./internal.js";

test("only legacy UTF-16 conversion loads the encoder, and subsequent conversions reuse it", {
  skip: typeof module.registerHooks !== "function" && "requires Node module load hooks",
}, async t => {
  let encoderUrl: string | undefined;
  let loads = 0;
  let abortOnImport: AbortController | undefined;
  const cancelled = new Error("cancelled while loading legacy encoder");
  const hooks = module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (specifier === "@kayahr/text-encoding") {
        encoderUrl = result.url;
        abortOnImport?.abort(cancelled);
      }
      return result;
    },
    load(url, context, nextLoad) {
      if (url === encoderUrl) loads++;
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const { createLineEndingExecutor } = await import("./command.js");
  const { evalSyncLineEndings } = await import("./sync.js");
  assert.equal(loads, 0, "importing commands must not load legacy tables");

  async function run(direction: Direction, input: Uint8Array, locale: string, args = ["-r"], signal = new AbortController().signal) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createLineEndingExecutor(direction, { limits: { chunkSize: 1 } })({
      command: direction, args, fs, cwd: "/", env: { LANG: locale }, signal,
      stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  }

  const wide = Buffer.from("\ufeffA\r\n", "utf16le");
  for (const direction of ["dos2unix", "unix2dos"] as const) {
    const expected = direction === "dos2unix" ? "A\n" : "A\r\n";
    for (const locale of ["C", "C.UTF-8", "en_US.ISO-8859-1", "ja_JP.EUC-JP", "xx.invalid"]) {
      assert.deepEqual(await run(direction, Buffer.from("A\r\n"), locale), {
        exitCode: 0, stdout: Buffer.from(expected), stderr: "",
      });
      assert.deepEqual(await run(direction, wide, locale, ["-u", "-r"]), {
        exitCode: 0, stdout: Buffer.from(expected, "utf16le"), stderr: "",
      });
    }
    for (const locale of ["C", "C.UTF-8", "en_US.ISO-8859-1"]) {
      assert.deepEqual(await run(direction, wide, locale), {
        exitCode: 0, stdout: Buffer.from(expected), stderr: "",
      });
    }
    assert.deepEqual(evalSyncLineEndings(direction, Buffer.from("A\r\n"), [], () => undefined), new Uint8Array(Buffer.from(expected)));
    assert.equal(evalSyncLineEndings(direction, wide, [], () => undefined), undefined);
    assert.equal(loads, 0, "byte, retained UTF-16, built-in locale and sync paths must not load legacy tables");
  }
  abortOnImport = new AbortController();
  await assert.rejects(run("dos2unix", wide, "ja_JP.EUC-JP", ["-r"], abortOnImport.signal), error => error === cancelled);
  abortOnImport = undefined;
  for (const direction of ["dos2unix", "unix2dos"] as const) {
    assert.deepEqual(await run(direction, Buffer.from("\ufeff日本\r\n", "utf16le"), "ja_JP.EUC-JP"), {
      exitCode: 0, stdout: Buffer.from([0xc6, 0xfc, 0xcb, 0xdc, ...(direction === "dos2unix" ? [10] : [13, 10])]), stderr: "",
    });
    assert.equal(loads, 1, "the legacy encoder module is loaded once");
  }
});
