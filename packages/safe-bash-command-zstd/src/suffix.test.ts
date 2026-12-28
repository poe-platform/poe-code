import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// Frames recorded with Zstandard 1.5.7, gzip and liblzma support enabled.
const payload = Buffer.from("b3JkaW5hcnkgZGVjb2RlZCByZXBvcnQKAP8K", "base64");
const fixtures = [
  [[".zst", ".zstd", ".tzst"], "KLUv/QRY2QAAb3JkaW5hcnkgZGVjb2RlZCByZXBvcnQKAP8KZlF+iQ=="],
  [[".gz", ".tgz"], "H4sIAAAAAAACA8svSsnMSyyqVEhJTc5PSU1RKEotyC8q4WL4zwUAQvja3BsAAAA="],
  [[".xz", ".txz"], "/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAab3JkaW5hcnkgZGVjb2RlZCByZXBvcnQKAP8KAABq8UoAsiLzsgABMxv3GYheH7bzfQEAAAAABFla"],
  [[".lzma"], "XQAAgAD//////////wA3nIisLztz4F5Wyt8J8Mgk/fvPp0vg45BAChoxkkHf//uxwAA="],
] as const;

for (const [suffixes, data] of fixtures) for (const suffix of suffixes) {
  for (const mode of ["named", "explicit", "remove"] as const) {
    test(`zstd decodes ${suffix} with ${mode} output`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const source = "/report" + suffix;
      const destination = mode === "explicit" ? "/decoded"
        : "/report" + ([".tzst", ".tgz", ".txz"].includes(suffix) ? ".tar" : "");
      const encoded = Buffer.from(data, "base64");
      await writeFuseFile(fs, source, encoded);
      const flags = mode === "explicit" ? ["-o", destination] : mode === "remove" ? ["--rm"] : [];
      const result = await run("zstd", ["-q", "-d", ...flags, source], chunks(), { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.length, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, destination)), payload);
      if (mode === "remove") await assert.rejects(resolveFusePath(fs, source), { code: "ENOENT" });
      else assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), encoded);
    });
  }
}

for (const mode of ["flat", "mirror"] as const) {
  test(`unzstd decodes tar aliases into the ${mode} output directory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/tree");
    await mkdirFusePath(fs, "/out");
    const encoded = Buffer.from(fixtures[1][1], "base64");
    await writeFuseFile(fs, "/tree/report.tgz", encoded);
    const result = await run("unzstd", ["-q", `--output-dir-${mode}=out`, "tree/report.tgz"], chunks(), { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.length, 0);
    const destination = mode === "flat" ? "/out/report.tar" : "/out/tree/report.tar";
    assert.deepEqual(Buffer.from(await readFuseFile(fs, destination)), payload);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/tree/report.tgz")), encoded);
  });
}

test("unzstd --rm retains a supported source when the derived output already exists", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const encoded = Buffer.from(fixtures[1][1], "base64");
  await writeFuseFile(fs, "/report.tgz", encoded);
  await writeFuseFile(fs, "/report.tar", Buffer.from("existing"));
  const result = await run("unzstd", ["-q", "--rm", "/report.tgz"], chunks(), { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EEXIST/);
  assert.equal(result.stdout.length, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/report.tar")).toString(), "existing");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/report.tgz")), encoded);
});
