import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum } from "./index.js";

const hash = "d41d8cd98f00b204e9800998ecf8427e";
// GNU coreutils 9.7 digest.c/getopt: unique prefixes, ordered modes,
// and POSIXLY_CORRECT stopping option parsing at the first operand.
for (const [name, args, posix, stdout, error] of [
  ["text prefix", ["--te"], undefined, `${hash}  -\n`, ""],
  ["binary prefix", ["--b"], undefined, `${hash} *-\n`, ""],
  ["text then tag", ["--text", "--tag"], undefined, `MD5 (-) = ${hash}\n`, ""],
  ["tag then text", ["--tag", "--text"], undefined, "", "--tag does not support --text mode"],
  ["ambiguous prefix", ["--t"], undefined, "", "option '--t' is ambiguous"],
  ["unknown option", ["--unknown"], undefined, "", "unrecognized option '--unknown'"],
  ["no option argument", ["--text=yes"], undefined, "", "option '--text' doesn't allow an argument"],
  ["permute operands", ["f", "--binary"], undefined, `${hash} *f\n`, ""],
  ["POSIX operands", ["f", "--binary"], "1", `${hash}  f\n${hash}  --binary\n`, ""],
  ["empty POSIX value", ["-", "--binary"], "", `${hash}  -\n${hash}  --binary\n`, ""],
  ["POSIX leading option", ["--binary", "f"], "1", `${hash} *f\n`, ""],
  ["explicit terminator", ["--", "--binary"], undefined, `${hash}  --binary\n`, ""],
] as const) {
  test(name, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const file of ["f", "--binary"]) await writeFuseFile(fs, "/" + file, new Uint8Array());
    let actual = "", stderr = "";
    const result = await command("md5sum", "md5", Infinity).execute({
      command: "md5sum", args: [...args], cwd: "/", env: posix === undefined ? {} : { POSIXLY_CORRECT: posix },
      fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { actual += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(actual, stdout);
    assert.equal(result.exitCode, error ? 1 : 0);
    if (error) assert.ok(stderr.includes(error), stderr);
    else assert.equal(stderr, "");
    if (posix === undefined) assert.equal(
      evalSyncChecksum("md5sum", new Uint8Array(), args, () => new Uint8Array()),
      error ? undefined : stdout,
    );
  });
}
