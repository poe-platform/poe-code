import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createMmdcCommand, runMmdc } from "./command.js";
import { MermaidError } from "./contracts.js";

const encoder = new TextEncoder();
const source = "flowchart LR\nA[Start] --> B[Done]\n";

async function fixture(format: string, input = "input.mmd", text = source) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, input === "-" ? "/input.mmd" : `/${input}`, encoder.encode(text));
  await writeFuseFile(fs, `/out.${format}`, encoder.encode("original"));
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  const output: Uint8Array[] = [];
  const context: CommandContext = {
    command: "mmdc",
    args: createCommandArguments(["-i", input, "-o", `out.${format}`, "-w", "160", "-H", "100", "--quiet"]).args,
    cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () { yield encoder.encode(text); })(),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); }
  };
  return { context, controller, cleanups, output, async saved() {
    return new TextDecoder().decode(await readFuseFile(fs, `/out.${format}`));
  } };
}

for (const format of ["svg", "png"]) {
  test(`${format} admits input, diagram and output storage and balances every reservation`, async () => {
    const run = await fixture(format);
    const reservations: number[] = [];
    let live = 0;
    let peak = 0;
    const result = await createMmdcCommand().execute({ ...run.context, memoryBudget: {
      reserve(bytes) {
        assert.ok(bytes > 0);
        reservations.push(bytes);
        live += bytes;
        peak = Math.max(peak, live);
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      }
    } });
    assert.equal(result.exitCode, 0);
    assert.ok(reservations.length > 3, "input, diagram structures and output must participate");
    assert.ok(peak > encoder.encode(await run.saved()).byteLength);
    assert.equal(live, 0);
    for (const cleanup of run.cleanups) await cleanup();
    assert.equal(live, 0);

    for (const stopAt of [1, Math.floor(reservations.length / 2), reservations.length]) {
      for (const input of ["input.mmd", "-"]) {
        const refused = await fixture(format, input);
        const reason = new MermaidError("E_LIMIT", "owner-memory-refusal");
        let calls = 0;
        await assert.rejects(runMmdc({ ...refused.context, memoryBudget: {
          reserve(bytes) {
            if (++calls === stopAt) throw reason;
            live += bytes;
            return () => { live -= bytes; };
          }
        } }), error => error === reason);
        assert.equal(live, 0);
        assert.equal(await refused.saved(), "original");
        assert.equal(refused.output.length, 0);
      }
    }
  });

  test(`${format} releases storage after cancellation and publication failure`, async () => {
    for (const failure of ["cancel", "publish"] as const) {
      const run = await fixture(format);
      const reason = new Error(failure);
      let live = 0;
      let calls = 0;
      await assert.rejects(runMmdc({ ...run.context,
        fs: failure === "publish" ? new Proxy(run.context.fs, { get(target, key) {
          if (key === "publish") return async () => { assert.ok(live > 0); throw reason; };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        } }) : run.context.fs,
        memoryBudget: { reserve(bytes) {
          live += bytes;
          if (failure === "cancel" && ++calls === 4) run.controller.abort(reason);
          return () => { live -= bytes; };
        } }
      }));
      assert.equal(live, 0);
      assert.equal(await run.saved(), "original");
      for (const cleanup of run.cleanups) await cleanup();
      assert.equal(live, 0);
    }
  });
}

test("local memory refusal and invalid input release owner reservations", async () => {
  for (const text of [source, "not a diagram"]) {
    const run = await fixture("svg", "input.mmd", text);
    let live = 0;
    let calls = 0;
    const result = await runMmdc({ ...run.context, memoryBudget: { reserve(bytes) {
      calls++;
      live += bytes;
      return () => { live -= bytes; };
    } } }, text === source ? { limits: { maxMemoryBytes: 4096 } } : {});
    assert.equal(result.exitCode, 1);
    assert.ok(calls > 0);
    assert.equal(live, 0);
    assert.equal(await run.saved(), "original");
  }
});


test("Markdown releases each published diagram before rendering the next", async () => {
  const run = await fixture("md", "input.md", ("```mermaid\n" + source + "```\n").repeat(2));
  let live = 0;
  const publications: number[] = [];
  const result = await runMmdc({ ...run.context,
    fs: new Proxy(run.context.fs, { get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
        publications.push(live);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } }),
    memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0);
  assert.equal(publications.length, 3);
  // Only the short Markdown replacement remains from the first diagram.
  assert.ok(publications[1]! < publications[0]! + 1024);
  assert.ok(publications[2]! < publications[0]!);
  assert.equal(live, 0);
});
