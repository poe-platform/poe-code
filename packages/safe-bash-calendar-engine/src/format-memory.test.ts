import assert from "node:assert/strict";
import { test } from "node:test";
import { TimeZone } from "./time-env/calendar.js";
import { DateFormatMemory, formatDate } from "./time-env/format.js";
import { settings } from "./time-env/shared.js";

const zone = new TimeZone("UTC");
const limits = settings({}).limits;

function recordingBudget(denyAt = Infinity) {
  let live = 0, peak = 0, calls = 0;
  const reason = { denied: true };
  return {
    reason,
    get live() { return live; }, get peak() { return peak; }, get calls() { return calls; },
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
      if (++calls === denyAt) throw reason;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "each reservation retires once");
        released = true;
        live -= bytes;
      };
    },
  };
}

for (const format of ["é🙂", "%Y%m%d", "é%Y"]) {
  test(`formatter admission precedes output construction: ${format}`, t => {
    const budget = recordingBudget(1);
    using memory = new DateFormatMemory(budget);
    const fields = t.mock.method(zone, "fields");
    assert.throws(() => formatDate(format, 0n, zone, limits, "C", undefined, undefined, memory), error => error === budget.reason);
    assert.equal(fields.mock.callCount(), 0);
    assert.equal(budget.calls, 1);
    assert.equal(budget.live, 0);
  });
}

for (const [format, locale] of [["%Y%:Y%:8z", "C"], ["é🙂%Y", "C"], ["%c %EY %Od", "ja_JP"], ["%OB %Ob %Oh", "pl_PL"], ["%64F %64N %64Y", "C"]]) {
  test(`formatter retains only the returned UTF-16 value: ${format}`, t => {
    const budget = recordingBudget();
    const expected = formatDate(format, 0n, zone, limits, locale);
    const join = Array.prototype.join;
    let observed = false;
    Array.prototype.join = function (this: string[], separator?: string) {
      if (separator === "" && this.at(-1) === "\n") {
        const units = this.reduce((size, value) => size + value.length, 0);
        assert.ok(budget.live >= units * 4, "pieces and joined result overlap");
        observed = true;
      }
      return join.call(this, separator);
    };
    t.after(() => { Array.prototype.join = join; });
    {
      using memory = new DateFormatMemory(budget);
      assert.equal(formatDate(format, 0n, zone, limits, locale, undefined, undefined, memory), expected);
      assert.equal(budget.live, expected.length * 2);
      assert.equal(observed, true);
    }
    assert.equal(budget.live, 0);
  });
}

test("formatter releases all allocations when any admission is denied", () => {
  const accepted = recordingBudget();
  {
    using memory = new DateFormatMemory(accepted);
    formatDate("é🙂%c%64Y%N", 0n, zone, limits, "ja_JP", undefined, undefined, memory);
  }
  for (let denied = 1; denied <= accepted.calls; denied++) {
    const budget = recordingBudget(denied);
    {
      using memory = new DateFormatMemory(budget);
      assert.throws(() => formatDate("é🙂%c%64Y%N", 0n, zone, limits, "ja_JP", undefined, undefined, memory), error => error === budget.reason);
    }
    assert.equal(budget.live, 0, `allocation ${denied}`);
  }
});

for (const format of ["%Y%Ed", "%Y%1000000000F"]) {
  test(`formatter releases storage on invalid or excessive format: ${format}`, () => {
    const budget = recordingBudget();
    {
      using memory = new DateFormatMemory(budget);
      assert.throws(() => formatDate(format, 0n, zone, settings({ limits: { maxOutputBytes: 64 } }).limits, "C", undefined, undefined, memory));
      assert.equal(budget.live, 0);
    }
    assert.equal(budget.live, 0);
  });
}

test("UTF-8 limits remain independent of UTF-16 storage", () => {
  const budget = recordingBudget();
  {
    using memory = new DateFormatMemory(budget);
    assert.equal(formatDate("é🙂", 0n, zone, settings({ limits: { maxOutputBytes: 7 } }).limits, "C", undefined, undefined, memory), "é🙂\n");
    assert.equal(budget.live, 8);
  }
  {
    using memory = new DateFormatMemory(budget);
    assert.throws(() => formatDate("é🙂", 0n, zone, settings({ limits: { maxOutputBytes: 6 } }).limits, "C", undefined, undefined, memory), { code: "EFBIG" });
  }
  assert.equal(budget.live, 0);
});

test("ordinary directive storage and admission operations grow linearly", () => {
  let previous: ReturnType<typeof recordingBudget> | undefined;
  for (const count of [8, 16, 32]) {
    const budget = recordingBudget();
    {
      using memory = new DateFormatMemory(budget);
      assert.equal(formatDate("%Y".repeat(count), 0n, zone, limits, "C", undefined, undefined, memory), "1970".repeat(count) + "\n");
      assert.equal(budget.live, (count * 4 + 1) * 2);
    }
    assert.equal(budget.live, 0);
    if (previous) {
      assert.ok(budget.peak > previous.peak && budget.peak <= previous.peak * 2);
      assert.ok(budget.calls > previous.calls && budget.calls <= previous.calls * 2);
    }
    previous = budget;
  }
});

test("distinct reservations may share the same release function", () => {
  let live = 0;
  const release = () => { live--; };
  {
    using memory = new DateFormatMemory({ reserve() { live++; return release; } });
    formatDate("%Y%m%d", 0n, zone, limits, "C", undefined, undefined, memory);
    assert.equal(live, 1);
  }
  assert.equal(live, 0);
});
