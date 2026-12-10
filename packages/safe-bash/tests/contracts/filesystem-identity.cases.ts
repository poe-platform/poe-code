import assert from "node:assert/strict";
import test from "node:test";
import type { FuseStat } from "@poe-code/safe-fs/runtime-core";

type Same<Actual, Expected> =
  (<Value>() => Value extends Actual ? 1 : 2) extends
  (<Value>() => Value extends Expected ? 1 : 2) ? true : false;

const minimal: FuseStat = { type: "file", size: 7n };

test("FuseStat display identity is optional and uses an opaque object domain", () => {
  const signature: Same<FuseStat["identityDomain"], object | undefined> = true;
  assert.equal(signature, true);
  assert.equal(minimal.identityDomain, undefined);
  assert.equal(minimal.dev, undefined);
  assert.equal(minimal.ino, undefined);
});

test("stat forwarding preserves the domain by reference without coercion", () => {
  const domain = Object.freeze({
    toString() { throw new Error("identity must not stringify"); },
    toJSON() { throw new Error("identity must not serialize"); },
    [Symbol.toPrimitive]() { throw new Error("identity must not coerce"); },
  });
  const stat: FuseStat = { ...minimal, identityDomain: domain, dev: 0n, ino: 12n };
  const forwarded: FuseStat = { ...stat, mode: 0o100400 };
  assert.equal(forwarded.identityDomain, domain);
  assert.equal(forwarded.dev, stat.dev);
  assert.equal(forwarded.ino, stat.ino);
  assert.notEqual(forwarded.identityDomain, Object.freeze({}));
});

test("equal domain descriptions remain distinct while forwarding keeps a shared domain", () => {
  const first: FuseStat = { ...minimal, identityDomain: { description: "same" }, dev: 3n, ino: 7n };
  const second: FuseStat = { ...minimal, identityDomain: { description: "same" }, dev: 3n, ino: 7n };
  assert.notEqual(first.identityDomain, second.identityDomain);
  const domain = Object.freeze({});
  const shared: FuseStat = { ...minimal, identityDomain: domain, dev: 3n, ino: 7n };
  assert.equal({ ...shared }.identityDomain, domain);
});

test("partial display identity remains representable", () => {
  const partial: FuseStat = { ...minimal, identityDomain: Object.freeze({}), dev: 1n };
  const unscoped: FuseStat = { ...minimal, dev: 1n, ino: 2n };
  assert.equal(partial.ino, undefined);
  assert.equal(unscoped.identityDomain, undefined);
});
