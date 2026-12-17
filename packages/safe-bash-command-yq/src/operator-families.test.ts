import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import type { MikeLimits } from "./native-work.js";

async function run(expression: string, input = "null", options: { args?: string[]; env?: Record<string, string>; files?: Record<string, string>; limits?: Partial<MikeLimits> } = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, text] of Object.entries(options.files ?? {})) await writeFuseFile(fs, name, new TextEncoder().encode(text));
  let stdout = "", stderr = "";
  const result = await createYqCommand({ limits: options.limits ?? {} }).execute({
    command: "yq", ...createCommandArguments([...(options.args ?? []), expression]), cwd: "/", env: options.env ?? {},
    fs, signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  for (const [name, text] of Object.entries(options.files ?? {})) assert.equal(new TextDecoder().decode(await readFuseFile(fs, name)), text);
  await fs.destroy();
  return { exitCode: result.exitCode, stdout, stderr };
}

// Mike Farah yq v4.53.3 documented examples: operators/{with,pivot,datetime,
// env-variable-operators,encode-decode,split-into-documents,flatten,load}.md.
// Additional cases recorded with v4.53.3 linux_amd64 SHA-256:
// fa52a4e758c63d38299163fbdd1edfb4c4963247918bf9c1c5d31d84789eded4.
for (const [expression, input, stdout] of [
  ["toyaml | fromyaml | .a", "a: cat", "cat\n"],
  ['format_datetime("2006-01-02T15:04:05.999999999Z07:00")', "2001-12-15T02:59:43.123456789Z", "2001-12-15T02:59:43.123456789Z\n"],
  ['with_dtf("2006/01/02"; . + "24h")', "2001/12/15", "2001/12/16\n"],
  ['with(.a; 3)', "a: 1", "a: 1\n"],
  ['.[] | split_doc | documentIndex', "[a,b]", "0\n1\n"],
  ["split_doc", "null", "null\n"],
  ["@csv", "[]", "\n"],
  ["flatten(1)", "[1,[2,[3]]]", "[1, 2, [3]]\n"],
  ["flatten(0)", "[1,[2,[3]]]", "[1, [2, [3]]]\n"],
  ["flatten", "[1,[2,[3]]]", "[1, 2, 3]\n"],
  ['with(.a; .b = "new" | .c = "other")', "a:\n  b: old\n", "a:\n  b: new\n  c: other\n"],
  ['with(.[]; .b = .a + " yum")', "- a: apple\n- a: banana\n", "- a: apple\n  b: apple yum\n- a: banana\n  b: banana yum\n"],
  ['with(.a; . = "new" | . style="single")', "a: old\n", "a: 'new'\n"],
  [".[] | split_doc", "- a: cat\n- b: dog\n", "a: cat\n---\nb: dog\n"],
  ['.a | format_datetime("Monday, 02-Jan-06 at 3:04PM")', "a: 2001-12-15T02:59:43.1Z", "Saturday, 15-Dec-01 at 2:59AM\n"],
  ['with_dtf("Monday, 02-Jan-06 at 3:04PM"; format_datetime("2006-01-02"))', "Saturday, 15-Dec-01 at 2:59AM", "2001-12-15\n"],
  ['format_datetime("Monday")', "2001-12-15", "Saturday\n"],
  ['from_unix | tz("UTC")', "1675301929", "2023-02-02T01:38:49Z\n"],
  ["to_unix", "2023-02-02T01:38:49+00:00", "1675301929\n"],
  ['tz("Australia/Sydney")', "2021-05-19T01:02:03Z", "2021-05-19T11:02:03+10:00\n"],
  ['with_dtf("Monday, 02-Jan-06 at 3:04PM MST"; . + "3h1m")', "Saturday, 15-Dec-01 at 2:59AM GMT", "Saturday, 15-Dec-01 at 6:00AM GMT\n"],
  ["@base64", "a special string", "YSBzcGVjaWFsIHN0cmluZw==\n"],
  ["@base64d", "V29ya3Mgd2l0aCBVVEYtMTYg8J+Yig==", "Works with UTF-16 😊\n"],
  ["@uri", "this has & special () characters *", "this+has+%26+special+%28%29+characters+%2A\n"],
  ["@urid", "hello+world%21", "hello world!\n"],
  ["@yaml | @base64", "a: apple", "YTogYXBwbGUK\n"],
  ["to_yaml(4) | from_yaml | .a.b", "a: {b: cat}", "cat\n"],
  ["@props | @propsd | .cool", "cool: thing", "thing\n"],
  ["to_csv | from_csv | .[0].cats", "- cats: great\n  dogs: cool", "great\n"],
  ["to_tsv | from_tsv | .[0].cats", "- cats: great\n  dogs: cool", "great\n"],
  ["@csv", "[cat, 'thing1,thing2', true, 3.40]", 'cat,"thing1,thing2",true,3.40\n'],
  ["@xml", "cool: {foo: bar, +@id: hi}", '<cool id="hi"><foo>bar</foo></cool>\n\n'],
  ["to_xml(1) | from_xml | .cool.foo", "cool: {foo: bar}", "bar\n"],
  ["@json | @jsond | .a", "a: 2", "2\n"],
  ["@sh", '"strings with spaces and a \'quote\'"', "strings' with spaces and a '\\'quote\\'\n"],
] as const) test(`yq operator family: ${expression}`, async () => {
  assert.deepEqual(await run(expression, input), { exitCode: 0, stdout, stderr: "" });
});

for (const [input, expected] of [
  ["[[foo,bar,baz],[sis,boom,bah,blah]]", '[["foo","sis"],["bar","boom"],["baz","bah"],[null,"blah"]]\n'],
  ["[{foo: a, bar: b},{foo: x, what: ever}]", '{"foo":["a","x"],"bar":["b",null],"what":[null,"ever"]}\n'],
  ["[]", "[]\n"],
] as const) test(`yq pivot: ${input}`, async () => {
  assert.deepEqual(await run("pivot", input, { args: ["-o=json", "-I=0"] }), { exitCode: 0, stdout: expected, stderr: "" });
});

for (const [expression, contents, stdout] of [
  ['load("data") | .a', "a: cat\n", "cat\n"],
  ['load_str("data")', "hello", "hello\n"],
  ['load_xml("data") | .a', "<a>cat</a>", "cat\n"],
  ['load_props("data") | .a', "a=cat", "cat\n"],
  ['load_base64("data")', "aGVsbG8=", "hello\n"],
] as const) test(`yq ${expression} reads only the injected filesystem`, async () => {
  assert.deepEqual(await run(expression, "null", { files: { "/data": contents } }), { exitCode: 0, stdout, stderr: "" });
  assert.deepEqual(await run(expression, "null", { args: ["--security-disable-file-ops"] }), { exitCode: 1, stdout: "", stderr: "Error: file operations have been disabled\n" });
});

for (const [expression, input, env, stdout, stderr] of [
  ["envsubst", "the ${pet} meows", { pet: "cat" }, "the cat meows\n", ""],
  ["envsubst", "the ${missing-dog} meows", {}, "the dog meows\n", ""],
  ["envsubst(nu)", "the ${missing-dog} meows", {}, "the dog meows\n", ""],
  ["envsubst(ne)", "the ${missing} meows", {}, "the  meows\n", ""],
  ["envsubst(ne)", "the ${pet-dog} meows", { pet: "" }, "", "Error: variable ${pet} set but empty\n"],
  ["envsubst(nu)", "${one} ${two}", {}, "", "Error: variable ${one} not set\nvariable ${two} not set\n"],
  ["envsubst(nu,ff)", "${one} ${two}", {}, "", "Error: variable ${one} not set\n"],
  ["envsubst", "${missing:-${pet}} $$pet", { pet: "cat" }, "cat $pet\n", ""],
] as const) test(`yq ${expression}: ${input}`, async () => {
  assert.deepEqual(await run(expression, JSON.stringify(input), { env }), { exitCode: stderr ? 1 : 0, stdout, stderr });
});

test("yq added operators preserve resource and security boundaries", async () => {
  assert.deepEqual(await run("envsubst", "'$SECRET'", { args: ["--security-disable-env-ops"] }), { exitCode: 1, stdout: "", stderr: "Error: env operations have been disabled\n" });
  for (const [expression, input, options, limit] of [
    ['load("data")', "null", { files: { "/data": "x".repeat(100) }, limits: { maxInputBytes: 50 } }, "maxInputBytes"],
    ["envsubst", "'$BIG'", { env: { BIG: "x".repeat(100) }, limits: { maxScalarBytes: 32 } }, "maxScalarBytes"],
    ["@base64d", "W1tbWzFdXV1d", { limits: { maxScalarBytes: 4 } }, "maxScalarBytes"],
  ] as const) {
    const result = await run(expression, input, options);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(limit), result.stderr);
  }
});

for (const expression of ["loadstr(\"data\")", "xml_load(\"data\")"]) test(`yq disables file alias ${expression}`, async () => {
  assert.deepEqual(await run(expression, "null", { args: ["--security-disable-file-ops"] }), { exitCode: 1, stdout: "", stderr: "Error: file operations have been disabled\n" });
});

test("yq date format scope is restored and now produces a timestamp", async () => {
  assert.deepEqual(await run('[with_dtf("2006/01/02"; "2001/12/15" | to_unix), ("2001-12-15" | to_unix)]', "null", { args: ["-o=json", "-I=0"] }), { exitCode: 0, stdout: "[1008374400,1008374400]\n", stderr: "" });
  assert.deepEqual(await run("now | tag", "", { args: ["-n"] }), { exitCode: 0, stdout: "!!timestamp\n", stderr: "" });
  const result = await run("to_unix", "2023-02-30T00:00:00Z");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
});

test("yq accounts for pivot padding and split documents", async () => {
  const input = JSON.stringify(Array.from({ length: 30 }, (_, index) => ({ [String(index)]: index })));
  const options = { limits: { maxNodes: 500 } };
  assert.equal((await run(".", input, options)).exitCode, 0);
  assert.deepEqual(await run("pivot", input, options), { exitCode: 1, stdout: "", stderr: "Error: yq limit exceeded: maxNodes\n" });
  assert.deepEqual(await run(".[] | split_doc", "[1,2]", { limits: { maxDocuments: 2 } }), { exitCode: 1, stdout: "", stderr: "Error: yq limit exceeded: maxDocuments\n" });
  assert.deepEqual(await run("@base64", "x".repeat(24), { limits: { maxScalarBytes: 30 } }), { exitCode: 1, stdout: "", stderr: "Error: yq limit exceeded: maxScalarBytes\n" });
});
