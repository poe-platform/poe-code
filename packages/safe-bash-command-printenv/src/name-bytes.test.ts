import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { getEnvironmentValue, setEnvironmentValue, shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createPrintenvCommand } from "./index.js";
import { evalSyncPrintenv } from "./printenv.js";

function invocation(args: ShellValue[]) {
 const env = { "�": "decoy", "��": "double", "café": "unicode", A: "plain", EMPTY: "", "": "hidden" };
 const retained = shellValueFromBytes(Uint8Array.of(0xff));
 setEnvironmentValue(env, "RAW", retained);
 const descriptors = Object.getOwnPropertyDescriptors(env);
 const argumentValues = createCommandArguments(args);
 const output = { stdout: [] as number[], stderr: [] as number[] };
 const context: CommandContext = {
  command: "printenv", args: argumentValues.args, argumentValues, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { output.stdout.push(...bytes); } },
  stderr: { async write(bytes) { output.stderr.push(...bytes); } },
 };
 return { context, output, retained, descriptors };
}

// Recorded GNU coreutils 9.4: invalid UTF-8 names are missing, even with literal
// replacement-character keys. Present operands still emit their exact bytes.
for (const bytes of [[0xff], [0x80], [0xc0, 0x80]]) {
 for (const option of [[], ["-0"], ["--null", "--"], ["--"]]) {
  test(`printenv matches exact name bytes ${bytes} with ${JSON.stringify(option)}`, async () => {
   const invalid = shellValueFromBytes(Uint8Array.from(bytes));
   const command = createPrintenvCommand();
   const delimiter = option.includes("-0") || option.includes("--null") ? 0 : 10;
   for (const mixed of [false, true]) {
    const { context, output, retained, descriptors } = invocation([
     ...option, ...(mixed ? ["A"] : []), invalid, ...(mixed ? ["RAW", "EMPTY"] : []),
    ]);
    try {
     assert.equal((await command.execute(context)).exitCode, 1);
     assert.deepEqual(output, { stdout: mixed ? [112, 108, 97, 105, 110, delimiter, 0xff, delimiter, delimiter] : [], stderr: [] });
     assert.deepEqual(Object.getOwnPropertyDescriptors(context.env), descriptors);
     assert.equal(getEnvironmentValue(context.env, "RAW"), retained);
     const recovery = createCommandArguments(["�", "��", "café", "A", "EMPTY", "RAW"]);
     output.stdout.length = 0;
     assert.equal((await command.execute({ ...context, args: recovery.args, argumentValues: recovery })).exitCode, 0);
     assert.deepEqual(output, { stdout: [...new TextEncoder().encode("decoy\ndouble\nunicode\nplain\n\n"), 0xff, 10], stderr: [] });
    } finally {
     await context.fs.destroy();
    }
   }
  });
 }
}

test("printenv accepts encoded Unicode names and preserves missing/empty operands", async () => {
 const { context, output } = invocation([
  shellValueFromBytes(new TextEncoder().encode("�")), shellValueFromBytes(new TextEncoder().encode("café")), "MISSING", "",
 ]);
 try {
  assert.equal((await createPrintenvCommand().execute(context)).exitCode, 1);
  assert.deepEqual(output, { stdout: [...new TextEncoder().encode("decoy\nunicode\n")], stderr: [] });
 } finally { await context.fs.destroy(); }
});

test("printenv preserves limits and recovers after an argument limit", async () => {
 const invalid = shellValueFromBytes(Uint8Array.of(0xff));
 const { context, output } = invocation([invalid]);
 const command = createPrintenvCommand({ limits: { maxArguments: 1, maxOutputBytes: 1 } });
 try {
  assert.equal((await command.execute(context)).exitCode, 1);
  const oversized = createCommandArguments([invalid, "A"]);
  await assert.rejects(async () => command.execute({ ...context, args: oversized.args, argumentValues: oversized }), { code: "EFBIG" });
  assert.equal((await command.execute(context)).exitCode, 1);
  assert.deepEqual(output, { stdout: [], stderr: [] });
 } finally { await context.fs.destroy(); }
});

test("synchronous printenv preserves literal Unicode name selection", () => {
 const env = { "�": "decoy", "café": "unicode", A: "plain", EMPTY: "" };
 const exported = new Set(Object.keys(env));
 assert.equal(evalSyncPrintenv(["�", "café", "A", "EMPTY"], exported, env), "decoy\nunicode\nplain\n\n");
 assert.equal(evalSyncPrintenv(["A", "MISSING"], exported, env), undefined);
});

test("synchronous printenv defers byte operands without decoding their identity", () => {
 const env = { "�": "decoy", "��": "double" };
 const exported = new Set(Object.keys(env));
 for (const bytes of [[0xff], [0x80], [0xc0, 0x80]]) {
  assert.equal(evalSyncPrintenv([shellValueFromBytes(Uint8Array.from(bytes))], exported, env), undefined);
 }
});
