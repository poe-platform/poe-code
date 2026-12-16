import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments } from "safe-bash-contracts";
import { parseEnvOptions } from "./commands/env-split.js";

// Recorded GNU env output (coreutils 9.4); argv0 is specified by env.c 9.7.
for (const bytes of [false, true]) {
 test(`env split debug preserves expansion and argument order (${bytes ? "bytes" : "text"})`, async () => {
  const source = 'child ${VALUE} ${MISSING} ""';
  const values = createCommandArguments(["-v", "-S", source]);
  const incoming = bytes ? values.withValues(values.args.map(arg => new TextEncoder().encode(arg))) : values;
  let stderr = "";
  const parsed = await parseEnvOptions(incoming.args, { VALUE: "a'b\n" }, new AbortController().signal, incoming, {}, async text => { stderr += text; });
  assert.deepEqual(parsed.operands, ["child", "a'b\n", ""]);
  assert.equal(stderr, "expanding ${VALUE} into 'a\\'b\\n'\nreplacing ${MISSING} with null string\nsplit -S:  'child ${VALUE} ${MISSING} \"\"'\n into:    'child'\n     &    'a\\'b\\n'\n     &    ''\n");
 });
}

test("env debug only reports splits after -v and retains diagnostics before a split error", async () => {
 let stderr = "";
 const trace = async (text: string) => { stderr += text; };
 await parseEnvOptions(["-S", "-v -S 'child ${VALUE}'"], { VALUE: "x" }, new AbortController().signal, undefined, {}, trace);
 assert.equal(stderr, "expanding ${VALUE} into 'x'\nsplit -S:  'child ${VALUE}'\n into:    'child'\n     &    'x'\n");
 stderr = "";
 await assert.rejects(parseEnvOptions(["-v", "-S", '${VALUE} "unfinished'], { VALUE: "x" }, new AbortController().signal, undefined, {}, trace), /no terminating quote/);
 assert.equal(stderr, "expanding ${VALUE} into 'x'\n");
 stderr = "";
 await parseEnvOptions(["-v", "-S", "${MISSING}"], {}, new AbortController().signal, undefined, {}, trace);
 assert.equal(stderr, "replacing ${MISSING} with null string\n");
});

test("env information stops parsing at its expanded position and respects boundaries and limits", async () => {
 for (const option of ["help", "version"]) {
  for (const args of [[`--${option}`], ["-v", "-a", "name", `--${option}`], ["-S", `--${option} --invalid`]]) {
   const parsed = await parseEnvOptions(args, {}, new AbortController().signal);
   assert.equal(parsed.flags.has(option), true);
   assert.deepEqual(parsed.operands, []);
  }
  for (const args of [["child", `--${option}`], ["--", `--${option}`], ["-a", `--${option}`]]) {
   assert.equal((await parseEnvOptions(args, {}, new AbortController().signal)).flags.has(option), false);
  }
 }
 await assert.rejects(parseEnvOptions(["-S", "--invalid", "--help"], {}, new AbortController().signal), /unrecognized option/);
 await assert.rejects(parseEnvOptions(["-S", "--help"], {}, new AbortController().signal, undefined, { arguments: 0 }), /argument limit/);
});
