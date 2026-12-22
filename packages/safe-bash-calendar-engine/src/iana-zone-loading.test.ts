import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const calendar = new URL("./time-env/calendar.ts", import.meta.url).href;

// Fresh processes keep other calendar tests from preloading Moment.
test("Bun loads timezone tables only for a valid named zone", { skip: !process.versions.bun }, () => {
  const result = spawnSync(process.execPath, ["--eval", `
    const { TimeZone } = await import(${JSON.stringify(calendar)});
    const loaded = () => Object.keys(require.cache).some(name => name.includes("moment-timezone"));
    if (loaded()) throw new Error("timezone tables loaded at import");
    for (const name of ["UTC", "GMT0", "Etc/UTC", "EST5", "EST5EDT", "Nope/Zone"]) {
      new TimeZone(name).fields(0n);
    }
    new TimeZone("+05:30", true).fields(0n);
    if (loaded()) throw new Error("timezone tables loaded without a named zone");
    const zone = new TimeZone("America/New_York");
    if (!loaded()) throw new Error("timezone tables not loaded for named zone");
    if (zone.fields(0n).zone !== "EST") throw new Error("missing timezone abbreviation");
  `], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("Bun propagates timezone loader failures instead of falling back to UTC", { skip: !process.versions.bun }, () => {
  const result = spawnSync(process.execPath, ["--eval", `
    const { mock } = await import("bun:test");
    const failure = new Error("timezone tables unavailable");
    mock.module("moment-timezone", () => { throw failure; });
    const { TimeZone } = await import(${JSON.stringify(calendar)});
    new TimeZone("UTC").fields(0n);
    try {
      new TimeZone("America/New_York");
    } catch (error) {
      if (error === failure) process.exit(0);
      throw error;
    }
    throw new Error("timezone loader failure was swallowed");
  `], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
