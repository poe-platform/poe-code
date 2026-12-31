import {expect, it} from "vitest";
import {run} from "../../run.js";
import {dump} from "../../dump.js";

it.each([
  'new Intl.DateTimeFormat(locale, options).format(50400000)',
  'new Date(50400000).toLocaleTimeString(locale, options)',
  'new Temporal.PlainTime(14).toLocaleString(locale, options)'
])("ignores overridden hour-cycle locale patterns in %s", async expression => {
  const result = await run(`const locale = "en-US-u-hc-h23";
    const results = [];
    for (const override of [{hour12: true}, {hourCycle: "h12"}]) {
      const options = {timeStyle: "short", timeZone: "UTC", ...override};
      results.push(${expression});
    }
    return results;`);
  expect(result).toMatchObject({ok: true, returnValue: ["2:00 PM", "2:00 PM"]});
});

it("uses the locale's default 24-hour cycle when hour12 overrides its extension", async () => {
  expect(await run(`const f = new Intl.DateTimeFormat("en-US-u-hc-h24", {
    timeStyle: "short", timeZone: "UTC", hour12: false
  }); return [f.resolvedOptions().locale, f.resolvedOptions().hourCycle, f.format(0)];`))
    .toMatchObject({ok: true, returnValue: ["en-US", "h23", "00:00"]});
});

it("retains an hour-cycle extension that agrees with the explicit option", async () => {
  expect(await run(`const f = new Intl.DateTimeFormat("en-US-u-hc-h11", {
    timeStyle: "short", timeZone: "UTC", hourCycle: "h11"
  }); return [f.resolvedOptions().locale, f.resolvedOptions().hourCycle, f.format(0)];`))
    .toMatchObject({ok: true, returnValue: ["en-US-u-hc-h11", "h11", "0:00 AM"]});
});

it("keeps a formatter's overridden pattern across a portable checkpoint", async () => {
  const source = `const f = new Intl.DateTimeFormat("en-US-u-hc-h23", {
    timeStyle: "short", timeZone: "UTC", hour12: true
  }); const before = f.format(50400000); await wait(); return [before, f.format(50400000)];`;
  let finish: (() => void) | undefined;
  const original = run(source, {bindings: {wait: () => new Promise<void>(resolve => {finish = resolve;})}});
  let checkpoint;
  try {checkpoint = JSON.parse(await dump(original));}
  finally {finish?.();}
  const live = await original;
  const resumed = await run(source, {snapshot: checkpoint, bindings: {wait: () => Promise.resolve()}});
  expect(resumed.returnValue).toEqual(live.returnValue);
  expect(live).toMatchObject({ok: true, returnValue: ["2:00 PM", "2:00 PM"]});
});
