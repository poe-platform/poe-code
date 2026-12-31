import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

// IEEE-754 binary64 words in big-endian order and recorded GNU od output.
const cases = [
  ["0100000000000000", "  7.2911220195563975e-304\n"],
  ["8100000000000000", " -7.2911220195563975e-304\n"],
  ["00ffffffffffffff", "   7.291122019556397e-304\n"],
  ["0100000000000001", "   7.291122019556399e-304\n"],
  ["0010000000000000", "  2.2250738585072014e-308\n"],
  ["8010000000000000", " -2.2250738585072014e-308\n"],
  ["0010000000000001", "   2.225073858507202e-308\n"],
  ["000fffffffffffff", "   2.225073858507201e-308\n"],
  ["0000000000000001", "                   5e-324\n"],
  ["8000000000000001", "                  -5e-324\n"],
  ["0000000000000000", "                        0\n"],
  ["8000000000000000", "                       -0\n"],
  ["7ff0000000000000", "                      inf\n"],
  ["fff0000000000000", "                     -inf\n"],
  ["7ff8000000000001", "                      nan\n"],
  ["fff8000000000001", "                     -nan\n"],
  ["3ff0000000000000", "                        1\n"],
  ["3ff4000000000000", "                     1.25\n"],
  ["3f1a36e2eb1c432d", "                   0.0001\n"],
  ["3ee4f8b588e368f1", "                    1e-05\n"],
  ["42d6bcc41e900000", "          100000000000000\n"],
  ["430c6bf526340000", "                    1e+15\n"],
  ["c31bd24c9313d244", "        -1957762674521233\n"],
  ["c31bd24c9313d245", "      -1957762674521233.2\n"],
  ["c31bd24c9313d246", "      -1957762674521233.5\n"],
  ["42ec27fd046f7a73", "        247664593828819.6\n"],
  ["42ec27fd046f7a74", "       247664593828819.62\n"],
  ["42ec27fd046f7a75", "       247664593828819.66\n"],
  ["430c6bf526340001", "       1000000000000000.1\n"],
  ["430c6bf526340002", "       1000000000000000.2\n"],
  ["430c6bf526340003", "       1000000000000000.4\n"],
  ["01000000000000008100000000000000",
    "000000  7.2911220195563975e-304 -7.2911220195563975e-304\n" +
    "               0100000000000000         8100000000000000  >................<\n000010\n", true],
] as const;

for (const format of ["f8", "fD"]) {
  for (const endian of ["little", "big"]) {
    for (const chunkSize of [1, 65536]) {
      test(`od ${format} retains GNU decimal precision in ${endian} ${chunkSize}-byte input`, async () => {
        for (const [hex, expected, mixed] of cases) {
          const bytes = Buffer.from(hex, "hex");
          if (endian === "little") {
            for (let offset = 0; offset < bytes.length; offset += 8) bytes.subarray(offset, offset + 8).reverse();
          }
          let stdout = "";
          const result = await createOdCommand().execute({
            command: "od",
            args: createCommandArguments([mixed ? "-Ax" : "-An", `-t${format}${mixed ? "x8z" : ""}`, `--endian=${endian}`]).args,
            cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
            stdin: (async function* () {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
            })(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write() { assert.fail("unexpected diagnostic"); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0, hex);
          assert.equal(stdout, expected, hex);
        }
      });
    }
  }
}
