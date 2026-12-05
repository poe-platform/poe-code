import {createFsFromVolume, Volume} from "memfs";
import {expect, it} from "vitest";
import {computeSafeJsShardKeys} from "../packages/safe-js/scripts/run-sharded-unit-tests.mjs";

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
