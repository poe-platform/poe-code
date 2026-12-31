import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";

it("restores module capabilities and aliases through a wide saved array", async () => {
  const source = `import {echo} from "fixture";
    const values = Array(131072).fill(null);
    values[0] = echo; values[values.length - 1] = echo;
    before(); await wait();
    return [values[0] === values[values.length - 1], values[values.length - 1](42)];`;
  const modules = {fixture: {echo: (value: number) => value}};
  let finish: (() => void) | undefined;
  let calls = 0;
  const before = () => {calls++;};
  const original = run(source, {modules, bindings: {before,
    wait: () => new Promise<void>(resolve => {finish = resolve;})}});
  let checkpoint;
  try {checkpoint = JSON.parse(await dump(original));}
  finally {finish?.();}
  await expect(original).resolves.toMatchObject({ok: true, returnValue: [true, 42]});
  await expect(run(source, {snapshot: checkpoint, modules,
    bindings: {before, wait: () => Promise.resolve()}}))
    .resolves.toMatchObject({ok: true, returnValue: [true, 42]});
  expect(calls).toBe(1);
});
