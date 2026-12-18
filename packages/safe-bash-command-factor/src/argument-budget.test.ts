import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { Budget, settings, type FactorLimits } from "./internal.js";

function budget(args: readonly string[], limits: Partial<FactorLimits>, signal = new AbortController().signal, argumentValues?: CommandContext["argumentValues"]): Budget {
  return new Budget({
    command: "factor", args, ...(argumentValues ? { argumentValues } : {}), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal,
    stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  }, settings({ limits }), signal);
}

for (const length of [16, 64]) test(`factor refuses ${length} argument units before scanning beyond its work budget`, t => {
  const argument = "1".repeat(length);
  const limited = budget([argument], { maxWork: 1 });
  const original = String.prototype.charCodeAt;
  let scans = 0;
  t.mock.method(String.prototype, "charCodeAt", function (this: string, offset: number) {
    if (this === argument) scans++;
    return original.call(this, offset);
  });
  assert.throws(() => limited.arguments(), /work limit exceeded/);
  assert.equal(scans, 0);
});

test("factor admits arguments against remaining work", () => {
  const limited = budget(["12", "3456"], { maxWork: 6 });
  limited.charge();
  assert.throws(() => limited.arguments(), /work limit exceeded/);
});

test("factor stops scanning as UTF-8 bytes exhaust admitted work", t => {
  const argument = "é".repeat(16);
  const admitted = budget([argument], { maxWork: argument.length });
  const original = String.prototype.charCodeAt;
  let scans = 0;
  t.mock.method(String.prototype, "charCodeAt", function (this: string, offset: number) {
    if (this === argument) scans++;
    return original.call(this, offset);
  });
  assert.throws(() => admitted.arguments(), /work limit exceeded/);
  assert.equal(scans, 1);
});

for (const owned of [false, true]) test(`factor preserves exact UTF-8 work and byte limits, owned=${owned}`, () => {
  for (const [argument, length] of [["1234", 4], ["é", 2], ["€", 3], ["😀", 4]] as const) {
    const values = owned ? createCommandArguments([argument]) : undefined;
    const args = values?.args ?? [argument];
    const admitted = budget(args, { maxWork: length, maxArgumentBytes: length }, undefined, values);
    assert.deepEqual(admitted.arguments(), [Buffer.from(argument).toString("latin1")]);
    assert.throws(() => admitted.charge(), /work limit exceeded/);
    assert.throws(() => budget(args, { maxWork: length - 1 }, undefined, values).arguments(), /work limit exceeded/);
    assert.throws(() => budget(args, { maxArgumentBytes: length - 1 }, undefined, values).arguments(), /argument bytes limit exceeded/);
  }
  assert.throws(() => budget(["é", "é"], { maxArgumentBytes: 3 }).arguments(), /argument bytes limit exceeded/);
});

test("factor rejects lone surrogates and NUL", () => {
  for (const argument of ["\ud800", "\udc00", "\ud800x"]) {
    assert.throws(() => budget([argument], {}).arguments(), /well-formed Unicode/);
  }
  assert.throws(() => budget(["\0"], {}).arguments(), /NUL/);
});

test("factor counts owned bytes without charging their replacement text", () => {
  const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(0xff, 0xc3, 0xa9))]);
  const admitted = budget(values.args, { maxWork: 3, maxArgumentBytes: 3 }, undefined, values);
  assert.deepEqual(admitted.arguments(), ["\xff\xc3\xa9"]);
  assert.throws(() => admitted.charge(), /work limit exceeded/);
});

test("factor observes cancellation during an admitted argument scan", t => {
  const argument = "1".repeat(64);
  const controller = new AbortController();
  const reason = new Error("cancel argument scan");
  const admitted = budget([argument], { maxWork: 64 }, controller.signal);
  const original = String.prototype.charCodeAt;
  let scans = 0;
  t.mock.method(String.prototype, "charCodeAt", function (this: string, offset: number) {
    if (this === argument && ++scans === 4) controller.abort(reason);
    return original.call(this, offset);
  });
  assert.throws(() => admitted.arguments(), error => error === reason);
  assert.equal(scans, 4);
});
