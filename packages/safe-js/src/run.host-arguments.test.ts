import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";
import {Budget} from "./interp/budget.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([
  {name: "BigInt", setup: "const value={count:9007199254740993n};", expected: [9007199254740993n, true]},
  {name: "cyclic graphs", setup: "const value={count:7};value.self=value;value.child={parent:value};", expected: [7, true]}
])("restores host arguments containing $name", async ({setup, expected}) => {
  const source = `${setup}const pending=read(value,value);value.count=0;return await pending;`;
  let snapshot: Awaited<ReturnType<typeof run>>["snapshot"] | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => {finish = resolve;});
    const execution = run(source, {snapshot, bindings: {
      read: declareHostOperation(async (value: {count: number | bigint; self?: unknown; child?: {parent: unknown}}, alias: unknown) => {
        await gate;
        return [value.count, value === alias && (value.self === undefined ||
          (value.self === value && value.child?.parent === value))];
      }, "re-issue")
    }});
    try { snapshot = JSON.parse(await dump(execution)); }
    finally { finish(); }
    await expect(execution).resolves.toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["fulfill", "reject"])("restores nested guest Promise arguments and aliases (%s)", async outcome => {
  const source = `let total=0;for(let i=0;i<200;i++)total+=i;
    const pending=wait();return [total,await consume({pending},pending)];`;
  let snapshot: Awaited<ReturnType<typeof run>>["snapshot"] | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    let finish!: () => void;
    const pending = new Promise<number>((resolve, reject) => {
      finish = () => outcome === "fulfill" ? resolve(7) : reject(new TypeError("bad"));
    });
    const execution = run(source, {snapshot,
      budget: new Budget({maxSteps: cycle === 0 ? 10000 : 50}),
      bindings: {
        wait: declareHostOperation(() => pending, "re-issue"),
        consume: declareHostOperation(async (box: {pending: Promise<number>}, value: Promise<number>) => {
          try { return [box.pending === value, await value]; }
          catch (error) { return [box.pending === value, (error as Error).name, (error as Error).message]; }
        }, "re-issue")
      }
    });
    try { snapshot = JSON.parse(await dump(execution)); }
    finally { finish(); }
    await expect(execution).resolves.toMatchObject({ok: true,
      returnValue: [19900, outcome === "fulfill" ? [true, 7] : [true, "TypeError", "bad"]]});
  }
});
