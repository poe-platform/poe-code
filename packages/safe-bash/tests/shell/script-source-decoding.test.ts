import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const [command, prefix] of [
  ["bash /job", "#"],
  ["sh /job", "#"],
  ["/job", "#"],
  ["source /job", "#"],
  ["/job", "#!/bin/bash\n#"],
] as const) test(`${command} validates and decodes the complete ${prefix.startsWith("#!") ? "shebang" : "plain"} script once`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const data = new TextEncoder().encode(`${prefix}${"a".repeat(4096)}\nsay é\n`);
  await writeFuseFile(fs, "/job", data, { mode: 0o755 });
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  const some = t.mock.method(Uint8Array.prototype, "some");
  const result = await shell.exec(command);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "é\n");
  assert.equal(result.stderr, "");
  assert.deepEqual({
    decoded: decode.mock.calls.filter(call => call.arguments[0]?.byteLength === data.byteLength).length,
    validated: some.mock.calls.filter(call => (call.this as Uint8Array).byteLength === data.byteLength).length,
  }, { decoded: 1, validated: 1 });
});

for (const [byte, diagnostic] of [
  [0, "cannot execute binary script"],
  [255, "cannot execute binary or non-UTF-8 script"],
] as const) test(`bash file operand preserves diagnostics for invalid byte ${byte}`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/job", Uint8Array.from([...new TextEncoder().encode("say must-not-run\n#"), byte]));
  const result = await shell.exec("bash /job");
  assert.equal(result.exitCode, 126);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `shell: line 1: /job: ${diagnostic}\n`);
});

test("a custom shebang interpreter receives its binary body without shell decoding", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/job", Uint8Array.from([...new TextEncoder().encode("#!/bin/probe\n"), 0, 255]), { mode: 0o755 });
  let calls = 0;
  commands.register({ name: "probe", execute(context) {
    assert.deepEqual(context.args, ["/job"]);
    calls++;
    return { exitCode: 7 };
  } });
  const result = await shell.exec("/job");
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(calls, 1);
});
