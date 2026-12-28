import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, type GhHttpRequest } from "./index.js";

async function request(args: string[], pages = ["{}"]): Promise<GhHttpRequest[]> {
  const requests: GhHttpRequest[] = [];
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  const command = createGhCommand({ http: async value => {
    requests.push(value);
    assert.ok(requests.length <= pages.length, "unexpected request");
    return { status: 200, headers: {}, body: new TextEncoder().encode(pages[requests.length - 1]) };
  } });
  try {
    const result = await command.execute({
      command: "gh", args: ["api", ...args], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return requests;
  } finally {
    await fs.destroy();
  }
}

// Recorded gh 2.67.0 semantics: signed 64-bit integers, decimal normalization,
// and strings on overflow. Compare wire bytes; JSON.parse would hide rounding.
for (const [input, json] of [
  ["42", "42"], ["-42", "-42"], ["-0", "0"], ["+00042", "42"],
  ["9007199254740991", "9007199254740991"],
  ["9007199254740993", "9007199254740993"],
  ["-9007199254740993", "-9007199254740993"],
  ["9223372036854775807", "9223372036854775807"],
  ["-9223372036854775808", "-9223372036854775808"],
  ["+009223372036854775807", "9223372036854775807"],
  ["-009223372036854775808", "-9223372036854775808"],
  ["9223372036854775808", '"9223372036854775808"'],
  ["-9223372036854775809", '"-9223372036854775809"'],
  ["+009223372036854775808", '"+009223372036854775808"'],
  ["18446744073709551615", '"18446744073709551615"'],
] as const) {
  test(`API typed integer preserves body bytes for ${input}`, async () => {
    const [value] = await request(["probe", "-F", `value=${input}`]);
    assert.equal(new TextDecoder().decode(value!.body), `{"value":${json}}`);
  });
  test(`API integer preserves query text for ${input}`, async () => {
    const [value] = await request(["probe", "-X", "GET", "-F", `value=${input}`]);
    assert.equal(new URL(value!.url).searchParams.get("value"), json.startsWith('"') ? input : json);
    assert.equal(value!.body.length, 0);
  });
}

test("API nested fields preserve integer tokens and raw strings independently", async () => {
  const [value] = await request(["probe",
    "-f", "raw=9223372036854775807",
    "-F", "rows[][id]=9007199254740993",
    "-F", "rows[][values][]=-9223372036854775808",
    "-F", "rows[][values][]=9223372036854775808",
    "-F", "nested[value]=9223372036854775807",
    "-F", "enabled=true", "-F", "missing=null",
  ]);
  assert.equal(new TextDecoder().decode(value!.body),
    '{"raw":"9223372036854775807","rows":[{"id":9007199254740993,"values":[-9223372036854775808,"9223372036854775808"]}],"nested":{"value":9223372036854775807},"enabled":true,"missing":null}');
});

test("API GraphQL pagination retains exact integer variables on every page", async () => {
  const requests = await request(["graphql", "--paginate",
    "-f", "query=query($id: Int) { probe(id: $id) { pageInfo { hasNextPage endCursor } } }",
    "-f", "operationName=Probe", "-F", "id=9223372036854775807",
    "-F", "values[]=-9223372036854775808", "-F", "values[]=9223372036854775808",
  ], [
    '{"data":{"probe":{"pageInfo":{"hasNextPage":true,"endCursor":"next"}}}}',
    '{"data":{"probe":{"pageInfo":{"hasNextPage":true,"endCursor":"last"}}}}',
    '{"data":{"probe":{"pageInfo":{"hasNextPage":false,"endCursor":null}}}}',
  ]);
  assert.equal(requests.length, 3);
  for (const [index, value] of requests.entries()) {
    const cursor = index === 0 ? "" : `,"endCursor":"${index === 1 ? "next" : "last"}"`;
    assert.equal(new TextDecoder().decode(value.body),
      '{"query":"query($id: Int) { probe(id: $id) { pageInfo { hasNextPage endCursor } } }","variables":{"id":9223372036854775807,"values":[-9223372036854775808,"9223372036854775808"]' + cursor + '},"operationName":"Probe"}');
  }
});
