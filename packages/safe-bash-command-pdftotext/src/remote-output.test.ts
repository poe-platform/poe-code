import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts/command";
import { publishPdfOutput } from "./retained-output.js";

  test("text output uses native atomic publication", async () => {
    const backing = createMemoryFileSystem();
    await backing.mkdir("/out");
    const fs=backing;
    const signal = new AbortController().signal;
    const context: CommandContext = { fs:fs.fuse!, signal, command: "pdf", args: [], cwd: "/", env: {},
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
    async function* chunks() { yield Uint8Array.of(0, 255); yield Uint8Array.of(3, 4); }
    await publishPdfOutput(context, "/out/result", chunks(), signal);
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(0, 255, 3, 4));
    assert.deepEqual((await fs.readdir("/out")).map(e => e.name), ["result"]);

    async function* competing() { yield Uint8Array.of(1); await fs.writeFile("/out/result", Uint8Array.of(7)); yield Uint8Array.of(2); }
    await assert.rejects(publishPdfOutput(context, "/out/result", competing(), signal));
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(7));
    assert.deepEqual((await fs.readdir("/out")).map(e => e.name), ["result"]);

    async function* broken() { yield Uint8Array.of(1); throw Error("producer failed"); }
    await assert.rejects(publishPdfOutput(context, "/out/result", broken(), signal), /producer failed/);
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(7));
    assert.deepEqual((await fs.readdir("/out")).map(e => e.name), ["result"]);
    const cancelled = new AbortController();
    async function* cancelling() { yield Uint8Array.of(1); cancelled.abort(Error("cancelled")); yield Uint8Array.of(2); }
    await assert.rejects(publishPdfOutput({ ...context, signal: cancelled.signal }, "/out/result", cancelling(), cancelled.signal), /cancelled/);
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(7));
    assert.deepEqual((await fs.readdir("/out")).map(e => e.name), ["result"]);
    await fs.symlink!("/out", "/alias");
    await publishPdfOutput(context, "/alias/result", chunks(), signal);
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(0, 255, 3, 4));
    await fs.writeFile("/out/result", Uint8Array.of(7));
    await fs.symlink!("/out/result", "/out/link");
    await assert.rejects(publishPdfOutput(context, "/out/link", chunks(), signal));
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(7));
    async function* moved() {
      yield Uint8Array.of(1);
      await fs.rename("/out", "/moved");
      await fs.mkdir("/out");
      await fs.writeFile("/out/result", Uint8Array.of(9));
      yield Uint8Array.of(2);
    }
    await assert.rejects(publishPdfOutput(context, "/out/result", moved(), signal));
    assert.deepEqual(await fs.readFile("/out/result"), Uint8Array.of(9));
    assert.deepEqual(await fs.readFile("/moved/result"), Uint8Array.of(7));
    assert.deepEqual((await fs.readdir("/moved")).map(e => e.name).sort(), ["link", "result"]);
  });
