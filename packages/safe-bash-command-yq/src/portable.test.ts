import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createMikeYqCommand } from "./mike.js";
import { createYqCommand } from "./query.js";

for (const [command, args, input, expected, diagnostic = ""] of [
  [createYqCommand, ["-o", "json", "-c", "."], "msg: hello, world\n", "{\"msg\":\"hello, world\"}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "expr: arr[0]\n", "{\"expr\":\"arr[0]\"}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "tpl: prefix-{name}\n", "{\"tpl\":\"prefix-{name}\"}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "hello, [world] {name}\n", "\"hello, [world] {name}\"\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "- arr[0]\n- prefix-{name}\n- unmatched]},{[\n", "[\"arr[0]\",\"prefix-{name}\",\"unmatched]},{[\"]\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "msg: &message hello, world\ncopy: *message\n", "{\"msg\":\"hello, world\",\"copy\":\"hello, world\"}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "msg: !!str hello, world # comment\n", "{\"msg\":\"hello, world\"}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "values: [hello, world, {name: value}]\n", "{\"values\":[\"hello\",\"world\",{\"name\":\"value\"}]}\n"],
  [createYqCommand, ["-o", "json", "-c", "."], "msg: foo:,bar\n", "{\"msg\":\"foo:,bar\"}\n"],
  [createYqCommand, ["-o", "json", "-r", ".b"], "a: 1\nb: héllo😀\n", "héllo😀\n"],
  [createYqCommand, ["-o", "json", "-c", ".[]"], "[1, 2, 3, 4]\n", "1\n2\n3\n4\n"],
  [createYqCommand, ["-p", "toml", "-o", "json", "-r", ".b"], 'b = "héllo"\n', "héllo\n"],
  [createMikeYqCommand, ["-p", "base64", "-o", "json", "."], "aMOpbGxv8J+YgA==", '"héllo😀"\n'],
  [createMikeYqCommand, ["-o", "base64", "."], '"héllo😀"', "aMOpbGxv8J+YgA=="],
  [createMikeYqCommand, ["-o", "json", "-I", "0", "sort"], '["é", "z", "😀", "a"]', '["a","z","é","😀"]\n'],
  [createMikeYqCommand, ["-o", "json", "-I", "0", '.[] | select(. == "hé*")'], '["héllo", "other"]', '"héllo"\n'],
  [createMikeYqCommand, ["-p", "json", "-o", "json", "-I", "0", "."], '"\\uFEFFhello"', '"\uFEFFhello"\n'],
  [createMikeYqCommand, ["-p", "base64", "-o", "json", "."], "@@@", "", "Error: invalid base64 input\n"],
] as const) test(`yq runs without Buffer: ${args.join(" ")}`, async () => {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "yq", args: [...args], stdin: toByteSource(new TextEncoder().encode(input)),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
  };
  const saved = globalThis.Buffer;
  let result;
  try { globalThis.Buffer = undefined as never; result = await command().execute(context); }
  finally { globalThis.Buffer = saved; }
  const decode = (chunks: Uint8Array[]) => chunks.map(chunk => new TextDecoder().decode(chunk)).join("");
  assert.equal(decode(stderr), diagnostic);
  assert.equal(result.exitCode, diagnostic ? 1 : 0);
  assert.equal(decode(stdout), expected);
});
