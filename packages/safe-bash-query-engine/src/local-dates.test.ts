import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { Budget, resolveJqLimits } from "./limits.js";
import { parse } from "./parser.js";
import { localtime } from "./dates.js";

for (const [zone, input, expected, formatted] of [
  ["EST5", 0, [1969, 11, 31, 19, 0, 0, 3, 364], "19:00 -0500"],
  ["EST5", 1719835200, [2024, 6, 1, 7, 0, 0, 1, 182], "07:00 -0500"],
  ["JST-9", 0, [1970, 0, 1, 9, 0, 0, 4, 0], "09:00 +0900"],
  ["JST-9", 1719835200, [2024, 6, 1, 21, 0, 0, 1, 182], "21:00 +0900"],
  ["UTC0", 0, [1970, 0, 1, 0, 0, 0, 4, 0], "00:00 +0000"],
  ["UTC0", 1719835200, [2024, 6, 1, 12, 0, 0, 1, 182], "12:00 +0000"],
  ["UTC+3", 0, [1969, 11, 31, 21, 0, 0, 3, 364], "21:00 -0300"],
  ["UTC+3", 1719835200, [2024, 6, 1, 9, 0, 0, 1, 182], "09:00 -0300"],
  ["<+0530>-5:30", 0, [1970, 0, 1, 5, 30, 0, 4, 0], "05:30 +0530"],
  ["<+0530>-5:30", 1719835200, [2024, 6, 1, 17, 30, 0, 1, 182], "17:30 +0530"],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", 0, [1969, 11, 31, 19, 0, 0, 3, 364], "19:00 -0500"],
  ["EST5EDT,M3.2.0/2,M11.1.0/2", 1719835200, [2024, 6, 1, 8, 0, 0, 1, 182], "08:00 -0400"],
  ["UTC", 0, [1970, 0, 1, 0, 0, 0, 4, 0], "00:00 +0000"],
  ["UTC", 1719835200, [2024, 6, 1, 12, 0, 0, 1, 182], "12:00 +0000"],
  ["Asia/Tokyo", 0, [1970, 0, 1, 9, 0, 0, 4, 0], "09:00 +0900"],
  ["Asia/Tokyo", 1719835200, [2024, 6, 1, 21, 0, 0, 1, 182], "21:00 +0900"],
  ["America/New_York", 0, [1969, 11, 31, 19, 0, 0, 3, 364], "19:00 -0500"],
  ["America/New_York", 1719835200, [2024, 6, 1, 8, 0, 0, 1, 182], "08:00 -0400"],
] as const) {
  test(`local date functions use TZ=${zone} at ${input}`, async () => {
    const previous = process.env.TZ;
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const variables = new Map();
    const interpreter = new Interpreter(budget, variables, undefined, { TZ: zone });
    const ast = parse('localtime, strflocaltime("%H:%M %z")', variables, budget);
    const values = [];
    for await (const value of interpreter.run(ast, input)) values.push(value);
    assert.deepEqual(values, [expected, formatted]);
    assert.equal(process.env.TZ, previous);
  });
}

test("POSIX localtime preserves fractional seconds around the epoch", () => {
  assert.deepEqual(localtime(-0.5, "EST5"), [1969, 11, 31, 19, 0, 0.5, 3, 364]);
  assert.deepEqual(localtime(0.25, "JST-9"), [1970, 0, 1, 9, 0, 0.25, 4, 0]);
});

test("localtime defaults to UTC for standalone sessions", async () => {
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  const session = createYqQuerySession({ signal: new AbortController().signal });
  try {
    session.compileOnce("localtime");
    assert.deepEqual((await session.run(1700000000).next()).value, [2023, 10, 14, 22, 13, 20, 2, 317]);
  } finally {
    await session.close();
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

for (const [filter, message] of [
  ["null | localtime", "localtime() requires numeric inputs"],
  ["1e20 | localtime", "error converting number of seconds since epoch to datetime"],
] as const) {
  test(`localtime rejects invalid input: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      await assert.rejects(session.run(null).next(), { message });
    } finally { await session.close(); }
  });
}

for (const [zone, input, expected] of [
  ["UTC", 0, "1970-01-01 00:00:00 +0000 UTC 0"],
  ["America/New_York", 0, "1969-12-31 19:00:00 -0500 EST 0"],
  ["America/New_York", 1719835200, "2024-07-01 08:00:00 -0400 EDT 1719835200"],
  ["Asia/Kolkata", 0, "1970-01-01 05:30:00 +0530 IST 0"],
  ["America/New_York", [1970, 0, 1, 0, 0, 0, 4, 0], "1970-01-01 00:00:00 -0500 EST 18000"],
  ["UTC", [1970, 0, 1, 0, 0, 0, 4, 0], "1970-01-01 00:00:00 +0000 UTC 0"],
] as const) {
  test(`strflocaltime formats ${JSON.stringify(input)} in ${zone}`, async () => {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    const variables = new Map();
    const interpreter = new Interpreter(budget, variables, undefined, { TZ: zone });
    const ast = parse('strflocaltime("%F %T %z %Z %s")', variables, budget);
    const values = [];
    for await (const value of interpreter.run(ast, JSON.parse(JSON.stringify(input)))) values.push(value);
    assert.deepEqual(values, [expected]);
  });
}

test("strflocaltime evaluates format streams and enforces value limits", async () => {
  const session = createYqQuerySession({ signal: new AbortController().signal, limits: { maxValueBytes: 20 } });
  try {
    session.compileOnce('strflocaltime("literal", "%Y%Y%Y%Y%Y%Y")');
    const stream = session.run(0);
    assert.equal((await stream.next()).value, "literal");
    await assert.rejects(stream.next(), /maxValueBytes/);
  } finally { await session.close(); }
});

for (const filter of ['strflocaltime(1)', 'null | strflocaltime("%F")', '[] | strflocaltime("%F")']) {
  test(`strflocaltime rejects invalid input: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      await assert.rejects(session.run(0).next(), /strflocaltime/);
    } finally { await session.close(); }
  });
}
