import { expect, it } from "vitest";
import { run } from "../../run.js";
import { dump } from "../../dump.js";
import { restore } from "../../restore.js";
import { Budget } from "../budget.js";
import { createUriGlobals } from "./uri.js";

// Native conversion and coercion observations recorded with Node.js 26.15.0.
const conversions = {
  encodeURI: { examples: ["a%20b/%F0%9F%8D%8B", "%2520%252F%25F0%259F%258D%258B"], space: "a%20b" },
  encodeURIComponent: { examples: ["a%20b%2F%F0%9F%8D%8B", "%2520%252F%25F0%259F%258D%258B"], space: "a%20b" },
  decodeURI: { examples: ["a b/🍋", " %2F🍋"], space: "a b" },
  decodeURIComponent: { examples: ["a b/🍋", " /🍋"], space: "a b" },
  escape: { examples: ["a%20b/%uD83C%uDF4B", "%2520%252F%25F0%259F%258D%258B"], space: "a%20b" },
  unescape: { examples: ["a b/🍋", " /\u00f0\u009f\u008d\u008b"], space: "a b" }
};

it.each(Object.entries(conversions).flatMap(([name, { examples }]) =>
  ["a b/🍋", "%20%2F%F0%9F%8D%8B"].map((input, index) => ({ name, input, expected: examples[index] }))))(
  "supports $name on $input", async ({ name, input, expected }) => {
    expect(await run(`return ${name}(${JSON.stringify(input)})`)).toMatchObject({
      ok: true, returnValue: expected
    });
  }
);

it.each(Object.entries(conversions).flatMap(([name, { space }]) => ([
  ["undefined", ["undefined"]], ["null", ["null"]], ["42", ["42"]], ["true", ["true"]], ["3n", ["3"]],
  ["Symbol('x')", ["TypeError", false, true]],
  ["({toString(){return 'a b'}})", [space]],
  ["({[Symbol.toPrimitive](hint){if(hint!=='string')throw 9;return 'a b'}})", [space]]
] as const)
  // These primitive strings are unchanged by every conversion after shared ToString.
  .filter(([input]) => name === "encodeURI" || !["null", "42", "true", "3n"].includes(input))
  .map(([input, expected]) => ({ name, input, expected }))))("matches coercion for $name($input)", async ({ name, input, expected }) => {
  const source = `try{return [${name}(${input})]}catch(error){return [error.name,error instanceof URIError,error instanceof TypeError]}`;
  expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
});

it.each([
  ...["encodeURI", "encodeURIComponent"].flatMap(name => ["\ud800", "\udfff"].map(input => ({ name, input }))),
  ...["decodeURI", "decodeURIComponent"].flatMap(name => ["%", "%GG", "%E0%A4", "%ED%A0%80", "%C0%AF"].map(input => ({ name, input })))
])("rejects malformed input for $name: $input", async ({ name, input }) => {
  expect(await run(`try{${name}(${JSON.stringify(input)});return false}catch(error){return error instanceof URIError && error instanceof Error}`))
    .toMatchObject({ ok: true, returnValue: true });
});

it.each(Object.keys(conversions))("exposes metadata and rejects construction for %s", async name => {
  expect(await run(`let rejected=false;try{new ${name}("x")}catch(error){rejected=error instanceof TypeError}return [${name}.name,${name}.length,rejected]`))
    .toMatchObject({ ok: true, returnValue: [name, 1, true] });
});

it.each(Object.entries(conversions).flatMap(([name, { space: expected }]) => ["pending", "completed"].map(mode => ({ name, expected, mode })) ))(
  "preserves $name in $mode checkpoints", async ({ name, expected, mode }) => {
    const source = `const alias=${name};await 0;return [alias===${name},alias("a b")]`;
    const pending = run(source);
    const completed = pending.catch(error => error);
    try {
      if (mode === "completed") await completed;
      const snapshot = restore(JSON.parse(await dump(pending)), { source });
      const result = await completed;
      expect(result).toMatchObject({ ok: true, returnValue: [true, expected] });
      expect(await run(source, { snapshot: result.snapshot })).toMatchObject({ ok: true, returnValue: [true, expected] });
      expect(await run(source, { snapshot })).toMatchObject({ ok: true, returnValue: [true, expected] });
    } finally { await completed; }
  }
);

it.each(Object.keys(conversions) as Array<keyof typeof conversions>)("charges %s input work", name => {
  const globals = createUriGlobals(new Budget({ maxSteps: 10 }));
  expect(() => globals[name].call(["%20".repeat(10)]))
    .toThrow(expect.objectContaining({ name: "SandboxError" }));
});

it.each(["encodeURI", "encodeURIComponent", "escape"] as const)("bounds %s output expansion", name => {
  const globals = createUriGlobals(new Budget({ stringLength: 4 }));
  expect(() => globals[name].call(["ą"]))
    .toThrow(expect.objectContaining({ name: "SandboxError" }));
});

it.each([
  ["escape", "AZaz09@*_+-./", "AZaz09@*_+-./"],
  ["escape", " \u0000éĀ🍋\ud800", "%20%00%E9%u0100%uD83C%uDF4B%uD800"],
  ["unescape", "%20%00%E9%u0100%uD83C%uDF4B%uD800", " \u0000éĀ🍋\ud800"],
  ["unescape", "%u00e9%ff", "éÿ"],
  ["unescape", "%U0041%uGGGG%GG%2%", "%U0041%uGGGG%GG%2%"],
  ["unescape", "%2520+%E9", "%20+é"]
])("preserves legacy code-unit semantics for %s", async (name, input, expected) => {
  expect(await run(`return ${name}(${JSON.stringify(input)})`)).toMatchObject({ ok: true, returnValue: expected });
});

it.each(Object.keys(conversions))("preserves mutable %s properties through checkpoints", async name => {
  const source = `const alias=${name};Object.defineProperty(alias,"name",{value:"changed",configurable:true});alias.extra=7;await 0;return [alias===${name},alias.name,alias.extra,alias("x")]`;
  const pending = run(source);
  const completed = pending.catch(error => error);
  try {
    await completed;
    const snapshot = restore(JSON.parse(await dump(pending)), { source });
    expect(await completed).toMatchObject({ ok: true, returnValue: [true, "changed", 7, "x"] });
    expect(await run(source, { snapshot })).toMatchObject({ ok: true, returnValue: [true, "changed", 7, "x"] });
  } finally { await completed; }
});
