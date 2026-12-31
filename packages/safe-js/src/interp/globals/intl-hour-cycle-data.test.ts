import {expect, it} from "vitest";
import {run} from "../../run.js";
import {dump} from "../../dump.js";

it("uses the pinned locale's 12-hour cycle after locale matching", async () => {
  expect(await run(`return [undefined, true, false].map(hour12 => {
    return new Intl.DateTimeFormat(["xx", "ja-JP"], {hour: "numeric", hour12}).resolvedOptions().hourCycle;
  });`)).toMatchObject({ok: true, returnValue: ["h23", "h11", "h23"]});
});

it.each([
  'new Intl.DateTimeFormat("ja", options).format(0)',
  'new Date(0).toLocaleTimeString("ja", options)',
  'new Temporal.PlainTime(0).toLocaleString("ja", options)'
])("uses Japanese midnight consistently in %s", async expression => {
  expect(await run(`const options = {hour: "numeric", hour12: true, timeZone: "UTC"}; return ${expression};`))
    .toMatchObject({ok: true, returnValue: "午前0時"});
});

it("retains the selected locale cycle through checkpoint restoration", async () => {
  const source = `const f = new Intl.DateTimeFormat("ja", {hour: "numeric", hour12: true, timeZone: "UTC"});
    await wait(); return [f.resolvedOptions().hourCycle, f.format(0), f.format(new Temporal.PlainTime(0))];`;
  let finish: (() => void) | undefined;
  const original = run(source, {bindings: {wait: () => new Promise<void>(resolve => {finish = resolve;})}});
  let checkpoint;
  try {checkpoint = JSON.parse(await dump(original));}
  finally {finish?.();}
  const live = await original;
  const resumed = await run(source, {snapshot: checkpoint, bindings: {wait: () => Promise.resolve()}});
  expect(resumed.returnValue).toEqual(live.returnValue);
  expect(live).toMatchObject({ok: true, returnValue: ["h11", "午前0時", "午前0時"]});
});
