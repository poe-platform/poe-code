import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueBytes, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { createSleepCommand } from "./index.js";

// Recorded GNU diagnostics (LC_ALL=C), also specified by coreutils v9.7 sleep.c.
// Help follows v9.7; version identifies the virtual implementation honestly.
const hint = "Try 'sleep --help' for more information.\n";
const cases: { args: ShellValue[]; stderr: string; exitCode?: number; env?: Record<string, string> }[] = [
 { args: [], stderr: "sleep: missing operand\n" + hint },
 { args: ["bad", "0", "worse"], stderr: "sleep: invalid time interval 'bad'\nsleep: invalid time interval 'worse'\n" + hint },
 // Recorded GNU coreutils 9.7-3 C-locale output for NBSP-prefixed infinity.
 { args: ["\u00a0inf", "bad"], stderr: "sleep: invalid time interval '\\302\\240inf'\nsleep: invalid time interval 'bad'\n" + hint },
 { args: ["inf", "--", "-1", "-0x1", "NaN"], stderr: "sleep: invalid time interval '-1'\nsleep: invalid time interval '-0x1'\nsleep: invalid time interval 'NaN'\n" + hint },
 // Recorded GNU coreutils 9.7-3 result: negative decimal underflow is invalid.
 { args: ["--", "-1e-9999"], stderr: "sleep: invalid time interval '-1e-9999'\n" + hint },
 // Coefficient variants and the hexadecimal control must also fail before waiting.
 { args: ["--", "-.1E-9999s"], stderr: "sleep: invalid time interval '-.1E-9999s'\n" + hint },
 { args: ["--", "-000.001e-9999m"], stderr: "sleep: invalid time interval '-000.001e-9999m'\n" + hint },
 { args: ["--", "-0x1p-9999"], stderr: "sleep: invalid time interval '-0x1p-9999'\n" + hint },
 { args: ["inf", "--", "-1e-9999", "bad"], stderr: "sleep: invalid time interval '-1e-9999'\nsleep: invalid time interval 'bad'\n" + hint },
 // Exponent digits do not make a zero coefficient nonzero.
 { args: ["--", "-0", "-0.000e-9999", "-.0E+9999d", "-000e9", "-0x0p-9999"], stderr: "", exitCode: 0 },
 { args: ["1e-9999", "+.1E-9999s", "000.001e-9999m"], stderr: "", exitCode: 0 },
 { args: ["a'b", "a\nb"], stderr: "sleep: invalid time interval 'a\\'b'\nsleep: invalid time interval 'a\\nb'\n" + hint },
 { args: ["é", "a\\b"], stderr: "sleep: invalid time interval '\\303\\251'\nsleep: invalid time interval 'a\\\\b'\n" + hint },
 { args: ["é", "a'b"], env: { LC_ALL: "C.UTF-8" }, stderr: "sleep: invalid time interval ‘é’\nsleep: invalid time interval ‘a'b’\n" + hint },
 { args: ["--wat"], stderr: "sleep: unrecognized option '--wat'\n" + hint },
 { args: ["-abc"], stderr: "sleep: invalid option -- 'a'\n" + hint },
 { args: ["--he=x"], stderr: "sleep: option '--help' doesn't allow an argument\n" + hint },
 { args: ["--v=x"], stderr: "sleep: option '--version' doesn't allow an argument\n" + hint },
 { args: ["--", "--help"], stderr: "sleep: invalid time interval '--help'\n" + hint },
 { args: ["--"], stderr: "", exitCode: 0 },
 { args: ["0", "0s", "0m"], stderr: "", exitCode: 0 },
];

// Recorded GNU coreutils 9.4/9.10 byte diagnostics in C and C.UTF-8.
for (const [hex, escaped, unicode = escaped] of [
 ["ff", "\\377"], ["80", "\\200"], ["c3", "\\303"],
 ["c0af", "\\300\\257"], ["eda080", "\\355\\240\\200"],
 ["61ff62", "a\\377b"], ["efbfbd", "\\357\\277\\275", "�"],
 ["cebb", "\\316\\273", "λ"], ["610a62", "a\\nb"],
 ["610962", "a\\tb"], ["615c62", "a\\\\b"], ["612762", "a\\'b", "a'b"],
 // Recorded locally with GNU coreutils 9.4: truncated/out-of-range UTF-8,
 // mixed valid and malformed bytes, the closing quote, and a four-byte scalar.
 ["e282", "\\342\\202"], ["f4908080", "\\364\\220\\200\\200"],
 ["c3a9ffefbfbd", "\\303\\251\\377\\357\\277\\275", "é\\377�"],
 ["e28099", "\\342\\200\\231", "\\’"], ["f09f9880", "\\360\\237\\230\\200", "😀"],
] as const) {
 for (const locale of ["C", "C.UTF-8"]) {
  cases.push({
   args: ["0", "--", shellValueFromBytes(Buffer.from(hex, "hex")), "0", "bad"],
   env: { LC_ALL: locale },
   stderr: (locale === "C"
    ? `sleep: invalid time interval '${escaped}'\nsleep: invalid time interval 'bad'\n`
    : `sleep: invalid time interval ‘${unicode}’\nsleep: invalid time interval ‘bad’\n`) + hint,
  });
 }
}

for (const { args, stderr: expected, exitCode = 1, env = { LC_ALL: "C" } } of cases) {
 const label = args.map(value => typeof value === "string" ? value : { hex: Buffer.from(shellValueBytes(value)).toString("hex") });
 test(`sleep CLI ${JSON.stringify(label)} in ${env.LC_ALL ?? "C"}`, async () => {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createSleepCommand({ scheduler: {
   now() { assert.fail("must not consult clock"); },
   setTimeout() { assert.fail("must not schedule a timer"); },
   clearTimeout() { assert.fail("must not clear a timer"); },
  } }).execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env,
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, exitCode);
  assert.equal(stdout, "");
  assert.equal(stderr, expected);
 });
}

for (const args of [["--help"], ["--h"], ["bad", "--he"], ["--version"], ["0", "--v"]]) {
 test(`sleep informational option ${args.join(" ")}`, async () => {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createSleepCommand().execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  if (args.at(-1)!.startsWith("--v")) {
   assert.equal(stdout, "sleep (safe-bash, GNU coreutils compatibility) 9.7\n");
  } else {
   assert.equal(stdout, "Usage: sleep NUMBER[SUFFIX]...\n  or:  sleep OPTION\n"
    + "Pause for NUMBER seconds, where NUMBER is an integer or floating-point.\n"
    + "SUFFIX may be 's','m','h', or 'd', for seconds, minutes, hours, days.\n"
    + "With multiple arguments, pause for the sum of their values.\n\n"
    + "      --help        display this help and exit\n"
    + "      --version     output version information and exit\n\n"
    + "GNU coreutils online help: <https://www.gnu.org/software/coreutils/>\n"
    + "Full documentation <https://www.gnu.org/software/coreutils/sleep>\n"
    + "Safe Bash waits use bounded timers and can be cancelled.\n");
  }
 });
}
