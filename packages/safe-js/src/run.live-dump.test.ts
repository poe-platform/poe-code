import { expect, it, vi } from "vitest";
import { run } from "./run.js";
import { dump, dumpCurrent } from "./dump.js";

it.each([dump, dumpCurrent])("captures and restores a live extension run before its host operation settles (%#)", async capture => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const controller = new AbortController();
  const execution = run("import {wait} from 'cap'; await wait();", {
    extensions: [],
    signal: controller.signal,
    modules: { cap: { wait: () => { started(); return new Promise(() => {}); } } }
  });
  const completion = execution.catch(error => error);
  try {
    await ready;
    const captured = capture(execution);
    // A turn boundary detects a stuck request without a timeout or wall-clock race.
    const captureReady = await Promise.race([
      captured.then(() => true),
      new Promise(resolve => setImmediate(() => resolve(false)))
    ]);
    expect(captureReady).toBe(true);
    const snapshot = JSON.parse(await captured);
    expect(snapshot).toMatchObject({version: 2});
    expect(snapshot.execution).toBeDefined();
    const wait = vi.fn(() => Promise.resolve());
    expect(await run("import {wait} from 'cap'; await wait();", {
      extensions: [], snapshot,
      modules: {cap: {wait}}
    })).toMatchObject({ok: true});
    expect(wait).toHaveBeenCalledTimes(1);
  } finally {
    controller.abort(new Error("cancel pending host operation"));
    expect(await completion).toMatchObject({ message: "cancel pending host operation" });
  }
});

it("does not interrupt a live run when its durable dump is requested", async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let finish!: (value: number) => void;
  const pending = new Promise<number>(resolve => { finish = resolve; });
  const execution = run("import {wait} from 'cap'; return await wait();", {
    extensions: [],
    modules: { cap: { wait: () => { started(); return pending; } } }
  });
  await ready;
  const snapshot = JSON.parse(await dump(execution));
  expect(snapshot).toMatchObject({version: 2});
  expect(snapshot.execution).toBeDefined();
  finish(7);
  expect(await execution).toMatchObject({ ok: true, returnValue: 7 });
  expect(JSON.parse(await dump(execution))).toMatchObject({version: 2});
  expect(await run("import {wait} from 'cap'; return await wait();", {
    extensions: [], snapshot,
    modules: {cap: {wait: () => Promise.resolve(9)}}
  })).toMatchObject({ok: true, returnValue: 9});
});
