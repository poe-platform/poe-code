import {createFsFromVolume, Volume} from "memfs";
import {expect, it, vi} from "vitest";
import {computeSafeJsShardKeys, runSafeJsShardedUnitTests} from "../packages/safe-js/scripts/run-sharded-unit-tests.mjs";

it.each(["src/lib.rs", "src/hash.ts", "scripts/build-wasm.mjs", "Cargo.toml", "Cargo.lock"])(
  "invalidates SafeJS unit shards when the shared checksum input %s changes", input => {
    const checksumInput = "/repo/packages/safe-bash-checksum-engine/" + input;
    const volume = Volume.fromJSON({
      [checksumInput]: "original",
      "/repo/packages/safe-js/src/crypto.test.ts": "test",
      "/repo/packages/safe-js/src/core.ts": "source",
    });
    const options = {fileSystem: createFsFromVolume(volume)};
    const shards = [{index: 0, isolate: false, files: ["packages/safe-js/src/crypto.test.ts"]}];
    const before = computeSafeJsShardKeys("/repo", shards, options);
    volume.writeFileSync(checksumInput, "changed");
    expect(computeSafeJsShardKeys("/repo", shards, options)[0].key).not.toBe(before[0].key);
  }
);

it("ignores Turbo logs while retaining source and test cache invalidation", () => {
  const fileSystem = createFsFromVolume(Volume.fromJSON({
    "/repo/packages/safe-js/src/run.ts": "source",
    "/repo/packages/safe-js/src/run.test.ts": "first test",
    "/repo/packages/safe-js/src/other.test.ts": "second test",
    "/repo/packages/safe-js/.turbo/turbo-test$colon$unit.log": "started",
  }));
  const shards = ["run", "other"].map((name, index) => ({
    index, isolate: false, files: [`packages/safe-js/src/${name}.test.ts`],
  }));
  const keys = () => computeSafeJsShardKeys("/repo", shards, { fileSystem }).map(shard => ({
    key: shard.key, fileKeys: shard.fileKeys,
  }));
  const before = keys();
  fileSystem.writeFileSync("/repo/packages/safe-js/.turbo/turbo-test$colon$unit.log", "started\npassed");
  expect(keys()).toEqual(before);
  fileSystem.writeFileSync("/repo/packages/safe-js/src/run.ts", "changed source");
  const sourceChanged = keys();
  expect(sourceChanged[0]).not.toEqual(before[0]);
  expect(sourceChanged[1]).not.toEqual(before[1]);
  fileSystem.writeFileSync("/repo/packages/safe-js/src/run.test.ts", "changed first test");
  const testChanged = keys();
  expect(testChanged[0]).not.toEqual(sourceChanged[0]);
  expect(testChanged[1]).toEqual(sourceChanged[1]);
});

it.each([
  ["native Turbo", ["/repo/node_modules/@turbo/linux-64/bin/turbo", "run", "build", "lint", "test:unit", "--filter=./packages/safe-js"], false],
  ["Node Turbo shim", ["/usr/bin/node", "/repo/node_modules/.bin/turbo", "run", "test:unit", "--filter=./packages/safe-js", "--cache-dir=/cache"], false],
  ["npm file selector", ["/usr/bin/node", "/usr/lib/node_modules/npm/bin/npm-cli.js", "run", "test:unit", "--", "src/run.test.ts"], true],
  ["npm name selector", ["npm", "run", "test:unit", "--", "--testNamePattern=checkpoint"], true],
  ["npm workspace flags", ["npm", "run", "test:unit", "--workspace=@poe-code/safe-js", "--include-workspace-root=false", "--if-present=false"], false],
] as const)("keeps full sharding separate from forwarded selectors: %s", (_name, argv, skipped) => {
  const fileSystem = createFsFromVolume(Volume.fromJSON({
    [`/proc/${process.ppid}/cmdline`]: argv.join("\0"),
    "/repo/packages/safe-js/src/run.test.ts": "test source",
  }));
  const spawn = vi.fn((_command: string, args: readonly string[]) => {
    expect(args).toContain("packages/safe-js/src/run.test.ts");
    return { status: 0, signal: null };
  });
  const result = runSafeJsShardedUnitTests("/repo", {
    fileSystem, environment: { POE_CHECK_CACHE: "0" }, spawn,
    markerPath: "/repo/node_modules/.cache/safe-js-shards-done.json",
  });
  expect(result.skipped).toBe(skipped);
  expect(spawn).toHaveBeenCalledTimes(skipped ? 0 : 1);
});
