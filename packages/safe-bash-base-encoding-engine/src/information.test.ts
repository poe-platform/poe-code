import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

// Recorded GNU coreutils 9.4: these option forms print help/version with status 0
// and empty stderr. Safe Bash identifies its own implementation in the text.
for (const name of ["base64", "base32", "basenc"] as const) {
  for (const [option, abbreviated] of [["--help", "--he"], ["--version", "--ver"]] as const) {
    test(`${name} ${abbreviated} and --dec ${option} preserve information output`, async () => {
      let expected: string | undefined;
      for (const args of [[option], ["--decode", option], ["--dec", option], [abbreviated], ["-w0", option, "-wno"], ["--wr", "76", abbreviated], [option, "-wno"]]) {
        let stdout = "", stderr = "";
        const result = await createBaseCommand(name, 0).execute({
          command: name, ...createCommandArguments(args), cwd: "/", env: {},
          fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
          stdin: { [Symbol.asyncIterator]() { assert.fail("information must not read stdin"); } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, `${name} ${args.join(" ")}: ${stderr}`);
        assert.equal(stderr, "");
        expected ??= stdout;
        assert.ok(expected.startsWith(option === "--help" ? `Usage: ${name} ` : `${name} (safe-bash virtual implementation)\n`));
        assert.equal(stdout, expected);
      }
    });
  }
}

test("base64 still decodes an ordinary abbreviated option", async () => {
  let stdout = "", stderr = "";
  const result = await createBaseCommand("base64", 8).execute({
    command: "base64", ...createCommandArguments(["--dec"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource("aGVsbG8="),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "hello", ""]);
});

// GNU coreutils 9.11 validates wrap arguments as encountered, before later help.
for (const args of [["-wno", "--help"], ["--wrap=no", "--version"], ["--wr", "no", "--he"], ["-wno", "-w0", "--help"]]) {
  test(`base64 validates wrap before information: ${args.join(" ")}`, async () => {
    let stdout = "", stderr = "";
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await createBaseCommand("base64", 0).execute({
        command: "base64", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { assert.fail("invalid wrap must not read stdin"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 1, stdout: "", stderr: "base64: invalid wrap size: 'no'\n",
      });
    } finally { await fs.destroy(); }
  });
}
