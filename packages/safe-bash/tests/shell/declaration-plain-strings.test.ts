import assert from "node:assert/strict";
import { test } from "node:test";
import { RustQuoter } from "safe-bash-command-printf/printf-quote";
import { setup } from "./helpers.js";

for (const locale of ["C", "C.UTF-8"]) {
  test(`plain declarations bypass quoter scans and renders in ${locale}`, async t => {
    const env = { empty: "", lower: "abc012", upper: "XYZ789", large: "aB09".repeat(1024) };
    const { shell } = setup({ env: { LC_ALL: locale, ...env } });
    t.after(() => shell.dispose());
    const scan = t.mock.method(RustQuoter.prototype, "scan");
    const render = t.mock.method(RustQuoter.prototype, "render");
    const encode = t.mock.method(TextEncoder.prototype, "encodeInto");
    const chunks: string[] = [];
    const result = await shell.exec("declare -p empty lower upper large", {
      stdout: { async write(bytes) { chunks.push(new TextDecoder().decode(bytes)); } },
    });
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.deepEqual(chunks, Object.entries(env).flatMap(([key, value]) => [
      `declare -x ${key}`, "=", `"${value}"`, "\n",
    ]));
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(render.mock.callCount(), 0);
    assert.equal(encode.mock.calls.filter(call => call.arguments[0] === env.large).length, 1);
  });
}

test("plain declaration quoting admits its output buffer before allocation", async t => {
  const { shell } = setup({ env: { value: "a".repeat(4096) } });
  t.after(() => shell.dispose());
  const chunks: string[] = [];
  await assert.rejects(shell.exec("declare -p value", {
    limits: { maxExpansionBytes: 4096 },
    stdout: { async write(bytes) { chunks.push(new TextDecoder().decode(bytes)); } },
  }), { limit: "maxExpansionBytes" });
  assert.deepEqual(chunks, ["declare -x value", "="]);
  const result = await shell.exec("declare -p value");
  assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", `declare -x value="${"a".repeat(4096)}"\n`]);
});

test("plain declaration scan observes cancellation before writing the value", async t => {
  const { shell } = setup({ env: { value: "a".repeat(4096) } });
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("cancel declaration scan");
  const chunks: string[] = [];
  await assert.rejects(shell.exec("declare -p value", {
    signal: controller.signal,
    stdout: { async write(bytes) {
      chunks.push(new TextDecoder().decode(bytes));
      if (chunks.at(-1) === "=") setImmediate(() => controller.abort(reason));
    } },
  }), error => error === reason);
  assert.deepEqual(chunks, ["declare -x value", "="]);
});

for (const locale of ["C", "C.UTF-8"]) {
  test(`declarations retain escaped, byte, Unicode, and associative quoting in ${locale}`, async t => {
    const { shell } = setup({ env: {
      LC_ALL: locale, escaped: 'a "$\\`', control: "a\n\t", unicode: "é", surrogate: "\ud800", del: "\x7f",
    } });
    t.after(() => shell.dispose());
    const result = await shell.exec(String.raw`byte=$'\xff'; declare -p escaped control unicode surrogate del byte; declare -A map=([abc]=plain ["a b"]='two words'); declare -p map`);
    const expected = [
      "declare -x escaped=\"a \\\"\\$\\\\\\`\"",
      "declare -x control=$'a\\n\\t'",
      locale === "C" ? "declare -x unicode=$'\\303\\251'" : "declare -x unicode=\"é\"",
      locale === "C" ? "declare -x surrogate=$'\\357\\277\\275'" : "declare -x surrogate=\"�\"",
      "declare -x del=$'\\177'",
      "declare -- byte=$'\\377'",
      "declare -A map=([abc]=\"plain\" [\"a b\"]=\"two words\" )",
      "",
    ].join("\n");
    assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", expected]);
  });
}

for (const missingBytes of [0, 1, 3]) {
  test(`plain declarations enforce the shared output limit, missing ${missingBytes} bytes`, async t => {
    const { shell } = setup({ env: { value: "abc123" } });
    t.after(() => shell.dispose());
    const expected = 'declare -x value="abc123"\n';
    const chunks: string[] = [];
    const running = shell.exec("declare -p value", {
      limits: { maxOutputBytes: expected.length - missingBytes },
      stdout: { async write(bytes) { chunks.push(new TextDecoder().decode(bytes)); } },
    });
    if (missingBytes) {
      await assert.rejects(running, { limit: "maxOutputBytes" });
      assert.equal(chunks.join(""), missingBytes === 1 ? expected.slice(0, -1) : "declare -x value=");
    } else {
      assert.equal((await running).exitCode, 0);
      assert.equal(chunks.join(""), expected);
    }
  });
}
