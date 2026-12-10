import { readFuseDirectory, readFuseFile, removeFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import test from "node:test";
import { isFsError } from "../../../src/contracts/errors.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";

for (const seed of [0x1234abcd, 0x7fffffff, 0xc0ffee]) {
  test(`seeded mixed-operation conformance against independent byte model: ${seed}`, async () => {
    let state = seed;
    const random = (): number => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    const client = new MockS3Client({ buckets: ["bucket"], pageSize: 1 });
    const fs = createS3FuseFileSystem({ transport: client, bucket: "bucket", prefix: "confined", allowNonAtomicRename: true });
    const model = new Map<string, Uint8Array>();
    const names = ["a", "b", "c", "é", "😀", "space ?", "literal%2F", "back\\slash", "x", "y"];
    for (let iteration = 0; iteration < 500; iteration++) {
      const name = names[random() % names.length]!;
      const target = names[random() % names.length]!;
      const payload = Uint8Array.from({ length: random() % 12 }, () => random() & 255);
      const previous = model.get(name);
      switch (random() % 7) {
        case 0:
          await writeFuseFile(fs, `/${name}`, payload);
          model.set(name, new Uint8Array(payload));
          break;
        case 1: {
          await writeFuseFile(fs, `/${name}`, payload, { flag: "a" });
          const result = new Uint8Array((previous?.length ?? 0) + payload.length);
          if (previous) result.set(previous);
          result.set(payload, previous?.length ?? 0);
          model.set(name, result);
          break;
        }
        case 2:
          if (previous) assert.deepEqual(await readFuseFile(fs, `/${name}`), previous);
          else await assert.rejects(readFuseFile(fs, `/${name}`), (error) => isFsError(error, "ENOENT"));
          break;
        case 3:
          await removeFusePath(fs, `/${name}`, { force: true });
          model.delete(name);
          break;
        case 4:
          if (previous) {
            const copied = await runCopy(fs, `/${name}`, `/${target}`);
            assert.equal(copied.exitCode, name === target ? 1 : 0, copied.stderr);
            model.set(target, new Uint8Array(previous));
          } else {
            const copied = await runCopy(fs, `/${name}`, `/${target}`);
            assert.equal(copied.exitCode, 1);
            assert.match(copied.stderr, /ENOENT/);
          }
          break;
        case 5:
          if (previous) {
            await renameFusePath(fs, `/${name}`, `/${target}`);
            if (name !== target) {
              model.delete(name);
              model.set(target, new Uint8Array(previous));
            }
          } else await assert.rejects(renameFusePath(fs, `/${name}`, `/${target}`), (error) => isFsError(error, "ENOENT"));
          break;
        case 6:
          if (previous) await assert.rejects(writeFuseFile(fs, `/${name}`, payload, { flag: "wx" }), (error) => isFsError(error, "EEXIST"));
          else {
            await writeFuseFile(fs, `/${name}`, payload, { flag: "wx" });
            model.set(name, new Uint8Array(payload));
          }
          break;
      }
      if (iteration % 25 === 0 || iteration === 499) {
        const expectedNames = [...model.keys()].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
        assert.deepEqual((await readFuseDirectory(fs, "/")).map((entry) => new TextDecoder().decode(entry.name)), expectedNames);
        for (const [key, expected] of model) {
          assert.deepEqual(await readFuseFile(fs, `/${key}`), expected);
          assert.equal((await statFusePath(fs, `/${key}`)).size, BigInt(expected.length));
        }
      }
    }
  });
}
