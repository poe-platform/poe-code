import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSleepCommand } from "./index.js";

// GNU coreutils 9.7 documents both current-locale and C-locale floating-point
// operands. Record the requested delay without waiting on a host timer.
const cases: { args: string[]; env: Record<string, string>; milliseconds?: number }[] = [
 { args: ["1,5"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 1500 },
 { args: ["1.5"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 1500 },
 { args: ["1,25e-2m", "0.25"], env: { LANG: "fr_FR.UTF-8" }, milliseconds: 1000 },
 { args: ["0x1,8p-1"], env: { LC_ALL: "de_DE.UTF-8", LC_NUMERIC: "C" }, milliseconds: 750 },
 { args: ["0,0005", ".0005"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 1 },
 { args: [",001"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 1 },
 { args: ["0,"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 0 },
 { args: ["1,5"], env: { LC_ALL: "", LC_NUMERIC: "", LANG: "de_DE.UTF-8" }, milliseconds: 1500 },
 { args: ["1,5"], env: { LC_NUMERIC: "de_DE.UTF-8", LANG: "C" }, milliseconds: 1500 },
 { args: ["1,5"], env: { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" } },
 { args: ["1,5"], env: { LC_NUMERIC: "POSIX", LANG: "de_DE.UTF-8" } },
 { args: ["1,5"], env: { LC_NUMERIC: "C.UTF-8" } },
 { args: ["1,5"], env: { LC_NUMERIC: "en_US.UTF-8" } },
 { args: ["1,5"], env: {} },
 { args: ["1.5"], env: { LC_NUMERIC: "invalid_locale!" }, milliseconds: 1500 },
 { args: ["1,5"], env: { LC_NUMERIC: "invalid_locale!" } },
 { args: ["1,5"], env: { LC_NUMERIC: "zz_ZZ.UTF-8" } },
 { args: ["1,2,3"], env: { LC_NUMERIC: "de_DE.UTF-8" } },
 { args: ["1,2.3"], env: { LC_NUMERIC: "de_DE.UTF-8" } },
 { args: ["0,1", "--", "-0,1"], env: { LC_NUMERIC: "de_DE.UTF-8" } },
 { args: ["--", "-0,1e-9999"], env: { LC_NUMERIC: "de_DE.UTF-8" } },
 { args: ["--", "-0,0e-9999"], env: { LC_NUMERIC: "de_DE.UTF-8" }, milliseconds: 0 },
];

for (const { args, env, milliseconds } of cases) {
 test(`sleep ${args.join(" ")} with ${JSON.stringify(env)}`, async () => {
  const values = createCommandArguments(args);
  const steps: number[] = [];
  let stdout = "", stderr = "";
  const result = await createSleepCommand({ scheduler: {
   now: () => 0,
   setTimeout(fn, ms) { steps.push(ms); queueMicrotask(fn); return fn; },
   clearTimeout() {},
  } }).execute({
   command: "sleep", args: values.args, argumentValues: values, cwd: "/", env: { LC_MESSAGES: "C", ...env },
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, milliseconds === undefined ? 1 : 0, stderr);
  assert.equal(stdout, "");
  assert.equal(stderr, milliseconds === undefined ? `sleep: invalid time interval '${args.at(-1)}'\nTry 'sleep --help' for more information.\n` : "");
  assert.deepEqual(steps, milliseconds ? [milliseconds] : []);
 });
}
