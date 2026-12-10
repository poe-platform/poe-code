import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts/command";
import { publishPdfOutput } from "./retained-output.js";

  test("text output uses native atomic publication", async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/out");
    const fs=backing;
    const signal = new AbortController().signal;
    const context: CommandContext = { fs:fs, signal, command: "pdf", args: [], cwd: "/", env: {},
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
    async function* chunks() { yield Uint8Array.of(0, 255); yield Uint8Array.of(3, 4); }
    await publishPdfOutput(context, "/out/result", chunks(), signal);
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(0, 255, 3, 4));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(e => new TextDecoder().decode(e.name)), ["result"]);

    async function* competing() { yield Uint8Array.of(1); await writeFuseFile(fs, "/out/result", Uint8Array.of(7)); yield Uint8Array.of(2); }
    await assert.rejects(publishPdfOutput(context, "/out/result", competing(), signal));
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(7));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(e => new TextDecoder().decode(e.name)), ["result"]);

    async function* broken() { yield Uint8Array.of(1); throw Error("producer failed"); }
    await assert.rejects(publishPdfOutput(context, "/out/result", broken(), signal), /producer failed/);
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(7));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(e => new TextDecoder().decode(e.name)), ["result"]);
    const cancelled = new AbortController();
    async function* cancelling() { yield Uint8Array.of(1); cancelled.abort(Error("cancelled")); yield Uint8Array.of(2); }
    await assert.rejects(publishPdfOutput({ ...context, signal: cancelled.signal }, "/out/result", cancelling(), cancelled.signal), /cancelled/);
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(7));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(e => new TextDecoder().decode(e.name)), ["result"]);
    await symlinkFusePath(fs, "/out", "/alias");
    await publishPdfOutput(context, "/alias/result", chunks(), signal);
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(0, 255, 3, 4));
    await writeFuseFile(fs, "/out/result", Uint8Array.of(7));
    await symlinkFusePath(fs, "/out/result", "/out/link");
    await assert.rejects(publishPdfOutput(context, "/out/link", chunks(), signal));
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(7));
    async function* moved() {
      yield Uint8Array.of(1);
      await renameFusePath(fs, "/out", "/moved");
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, "/out/result", Uint8Array.of(9));
      yield Uint8Array.of(2);
    }
    await assert.rejects(publishPdfOutput(context, "/out/result", moved(), signal));
    assert.deepEqual(await readFuseFile(fs, "/out/result"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/moved/result"), Uint8Array.of(7));
    assert.deepEqual((await readFuseDirectory(fs, "/moved")).map(e => new TextDecoder().decode(e.name)).sort(), ["link", "result"]);
  });
