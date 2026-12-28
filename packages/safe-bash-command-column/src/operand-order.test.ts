import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createColumnCommand } from "./index.js";
import { helpText } from "./options.js";

async function run(args: readonly string[], posix: string | undefined) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, content] of Object.entries({
    left: "a\nbb\n", "-t": "cc\nddd\n", "--table": "ee\nfff\n",
    "--": "marker\n", "--help": "help file\n", "--version": "version file\n",
  })) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createColumnCommand().execute({
    command: "column", args, cwd: "/", fs,
    env: { COLUMNS: "80", LC_ALL: "C.UTF-8", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) },
    signal: new AbortController().signal, stdin: toByteSource("a\nbb\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded list output from util-linux 2.39.3, with both option-looking files present.
for (const posix of ["1", "", undefined]) {
  for (const [option, suffix] of [["-t", "cc\tddd"], ["--table", "ee\tfff"]] as const) {
    test(`column operand ordering: ${option}, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      const list = `a\tbb\t${suffix}\n`;
      for (const first of ["left", "-"]) {
        assert.deepEqual(await run([first, option], posix), {
          exitCode: 0, stdout: posix === undefined ? "a\nbb\n" : list, stderr: "",
        });
      }
      assert.deepEqual(await run([option, "left"], posix), {
        exitCode: 0, stdout: "a\nbb\n", stderr: "",
      });
      assert.deepEqual(await run(["--", "left", option], posix), {
        exitCode: 0, stdout: list, stderr: "",
      });
    });
  }

  for (const [option, information, content] of [
    ["--help", helpText, "help file"],
    ["--version", "column (safe-bash virtual implementation)\n", "version file"],
  ] as const) {
    test(`column information ordering: ${option}, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      assert.deepEqual(await run([option, "left", "--bad"], posix), {
        exitCode: 0, stdout: information, stderr: "",
      });
      assert.deepEqual(await run(["left", option], posix), {
        exitCode: 0, stdout: posix === undefined ? information : `a\t\tbb\t\t${content}\n`, stderr: "",
      });
    });
  }
}

test("column keeps every trailing token literal after a POSIX operand", async () => {
  assert.deepEqual(await run(["left", "--", "-t", "--table"], "1"), {
    exitCode: 0, stdout: "a\tbb\tmarker\tcc\tddd\tee\tfff\n", stderr: "",
  });
});
