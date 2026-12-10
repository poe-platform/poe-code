import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("kernel FUSE loads the ABI selected by its build headers", { skip: process.platform !== "linux" }, async context => {
  const scratch = process.env.SAFE_FS_KERNEL_TEST_ROOT ?? resolve(root, "out");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(resolve(scratch, "fuse-library-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const binary = resolve(directory, "loader-test");
  await execute("cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", "-pthread",
    "-ffunction-sections", "-fdata-sections", "-Wl,--gc-sections",
    "-D_FILE_OFFSET_BITS=64", "-DNAPI_VERSION=6",
    "-I" + require("node-api-headers").include_dir,
    "-I" + (process.env.SAFE_FS_FUSE_HEADERS ?? "/usr/include/fuse3"),
    fileURLToPath(new URL("./fixtures/kernel-fuse-library.c", import.meta.url)), "-o", binary, "-ldl"],
  { env: { ...process.env, TMPDIR: directory } });
  for (const scenario of ["matched", "missing", "version", "symbol", "constructor"]) {
    await context.test(scenario, async () => {
      const result = await execute(binary, [scenario]);
      assert.equal(result.stderr, "");
    });
  }
});
