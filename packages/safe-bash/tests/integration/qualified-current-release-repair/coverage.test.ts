import assert from "node:assert/strict";
import test from "node:test";

const { validateRuntimeCoverage } = await import(new URL("../../plugins/qualified-current-release/runtime-coverage.mjs", import.meta.url).href);
const { consumerGroups } = await import(new URL("../../plugins/qualified-current-release/consumers.mjs", import.meta.url).href);
const canonical = { name: "canonical", files: ["tests/example.test.mts"], runtime: ["example.test.mjs"], nodeTests: 23 };

test("all configured groups satisfy mandatory runtime coverage", () => validateRuntimeCoverage(consumerGroups));
test("self-contained atomic consumer has its own executable identity route", () => {
  const group = consumerGroups.find((entry: { name: string }) => entry.name === "webdav-atomic-independent");
  assert.deepEqual(group.files, ["tests/fs/webdav/atomic-extension-independent/consumer.mts"]);
  assert.deepEqual(group.runtime, ["consumer.mjs"]); assert.equal(group.consumerIdentity, true);
  const service = consumerGroups.find((entry: { name: string }) => entry.name === "webdav-atomic");
  assert.equal(service.files.length, 3); assert.deepEqual(service.runtime, []); assert.equal(service.companions, undefined);
});
test("TLS-only noncanonical inputs can remain explicitly compile-only", () => {
  const group = { name: "tls", files: ["consumer.mts"], runtime: [] };
  validateRuntimeCoverage([group]);
});
test("empty canonical runtime list fails even without nodeTests metadata", () => assert.throws(() => validateRuntimeCoverage([{ ...canonical, runtime: [], nodeTests: undefined }]), /mandatory canonical/));
test("nodeTests without execution fails for noncanonical names too", () => assert.throws(() => validateRuntimeCoverage([{ ...canonical, files: ["consumer.mts"], runtime: [] }]), /nodeTests requires/));
test("identity-only consumer cannot become compile-only", () => assert.throws(() => validateRuntimeCoverage([{ name: "atomic", files: ["consumer.mts"], runtime: [], consumerIdentity: true }]), /requires execution/));
test("renamed canonical companion is mandatory", () => assert.throws(() => validateRuntimeCoverage([{ name: "renamed", files: [], companions: ["example.test.mts"], companionNames: ["holdout.test.mts"], runtime: [] }]), /mandatory canonical/));
test("runtime must resolve to a declared input", () => assert.throws(() => validateRuntimeCoverage([{ ...canonical, runtime: ["example.test.mjs", "missing.mjs"] }]), /no input/));
test("duplicate runtime cannot manufacture extra execution", () => assert.throws(() => validateRuntimeCoverage([{ ...canonical, runtime: ["example.test.mjs", "example.test.mjs"] }]), /duplicate runtime/));
for (const count of [0, -1, 1.5, NaN]) test(`invalid nodeTests ${count} fails before execution`, () => assert.throws(() => validateRuntimeCoverage([{ ...canonical, nodeTests: count }]), /invalid nodeTests/));
