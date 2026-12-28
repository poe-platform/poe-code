import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, type GhCommandOptions } from "./index.js";

const encoder = new TextEncoder();

function harness(pages: string[], options: GhCommandOptions = {}, write?: (text: string) => Promise<void>) {
  let requests = 0;
  let stdout = "";
  let stderr = "";
  const command = createGhCommand({ ...options, http: async () => {
    const body = pages[requests++];
    assert.notEqual(body, undefined, "unexpected page request");
    return { status: 200, body: encoder.encode(body), headers: requests < pages.length
      ? { link: `<https://api.github.com/probe?page=${requests + 1}>; rel="next"` } : {} };
  } });
  return {
    get requests() { return requests; },
    async run(flags: string[] = [], signal = new AbortController().signal) {
      const result = await command.execute({ command: "gh", args: ["api", "probe", "--paginate", ...flags],
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
          const text = new TextDecoder().decode(bytes);
          await write?.(text);
          stdout += text;
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    },
  };
}

for (const { name, pages, expected } of [
  { name: "singleton pages", pages: ["[1]", "[2]"], expected: [1, 2] },
  { name: "empty middle and last pages", pages: ["[1]", "[]", "[2]", "[]"], expected: [1, 2] },
  { name: "empty first page", pages: ["[]", "[1]"], expected: [1] },
  { name: "all empty pages", pages: ["[]", "[]"], expected: [] },
  { name: "one empty page", pages: ["[]"], expected: [] },
  { name: "one page", pages: ["[1,2]"], expected: [1, 2] },
  { name: "nested items and whitespace", pages: [' \n[ [1], {"x": "]"} ]\n', ' [ null, "é" ] '], expected: [[1], { x: "]" }, null, "é"] },
]) {
  test(`API raw pagination joins ${name} into one JSON array`, async () => {
    const h = harness(pages);
    const result = await h.run();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
    assert.equal(h.requests, pages.length);
  });
}

test("API pagination preserves raw number and string tokens", async () => {
  const result = await harness(['[9007199254740993,1e2]', '["\\u0061"]']).run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '[9007199254740993,1e2,"\\u0061"]');
});

test("API slurp preserves empty and singleton page arrays", async () => {
  const result = await harness(["[1]", "[]", "[2]", "[]"]).run(["--slurp"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [[1], [], [2], []]);
});

for (const { flags, expected } of [
  { flags: ["--jq", ".[0]"], expected: "1\n2\n" },
  { flags: ["--template", "{{range .}}{{.}}{{end}}"], expected: "12" },
]) {
  test(`API ${flags[0]} still renders each page separately`, async () => {
    const result = await harness(["[1]", "[2]"]).run(flags);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  });
}

for (const { pages, template, expected, flags = [] } of [
  { pages: ["[1]", "[]", "[2]"], template: "{{range .}}{{.}}{{end}}", expected: "12" },
  { pages: ["[]", "[]"], template: "{{range .}}{{.}}{{end}}", expected: "" },
  { pages: ["[1]", "[]", "[2]"], template: "{{range .}}{{.}}\n{{end}}", expected: "1\n2\n" },
  { pages: ["[1]", "[]", "[2]"], template: "{{range .}}{{.}}{{end}}\n\n", expected: "1\n\n\n\n2\n\n" },
  { pages: ["[1]", "[]", "[2]"], template: "{{range .}}{{range .}}{{.}}{{end}}{{end}}", expected: "12", flags: ["--slurp"] },
]) {
  test(`API template pagination preserves bytes: ${JSON.stringify({ pages, template, flags })}`, async () => {
    const h = harness(pages);
    const result = await h.run(["--template", template, ...flags]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(h.requests, pages.length);
  });
}

for (const maxOutputBytes of [5, 6]) {
  test(`API template pagination counts only rendered UTF-8 bytes with budget ${maxOutputBytes}`, async () => {
    const h = harness(['["é"]', "[]", '["😀"]'], { limits: { maxOutputBytes } });
    const result = await h.run(["--template", "{{range .}}{{.}}{{end}}"]);
    assert.equal(result.exitCode, maxOutputBytes === 6 ? 0 : 1, result.stderr);
    assert.equal(result.stdout, maxOutputBytes === 6 ? "é😀" : "é");
    if (maxOutputBytes === 5) assert.match(result.stderr, /output byte limit/u);
    assert.equal(h.requests, 3);
  });
}

test("API include preserves each response header and array body", async () => {
  const result = await harness(["[1]", "[2]"]).run(["--include"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'HTTP/2.0 200\r\nlink: <https://api.github.com/probe?page=2>; rel="next"\r\n\r\n[1]HTTP/2.0 200\r\n\r\n[2]');
});

test("API pagination awaits page output before fetching the next page", async () => {
  let entered!: () => void;
  let release!: () => void;
  const writing = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const h = harness(["[1]", "[2]"], {}, async () => { entered(); await blocked; });
  const pending = h.run();
  await writing;
  assert.equal(h.requests, 1);
  release();
  const result = await pending;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [1, 2]);
});

test("API pagination stops fetching when output is cancelled or fails", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const h = harness(["[1]", "[2]"], {}, async () => {
      if (cancel) controller.abort();
      else throw new Error("sink failed");
    });
    if (cancel) await assert.rejects(h.run([], controller.signal), { name: "AbortError" });
    else {
      const result = await h.run();
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /sink failed/u);
    }
    assert.equal(h.requests, 1);
  }
});

for (const { limits, requests, error } of [
  { limits: { maxItems: 1 }, requests: 2, error: "item limit" },
  { limits: { maxHttpRequests: 1 }, requests: 1, error: "HTTP request limit" },
  { limits: { maxHttpBytes: 5 }, requests: 2, error: "HTTP byte limit" },
  { limits: { maxOutputBytes: 1 }, requests: 1, error: "output byte limit" },
  { limits: { maxOutputBytes: 3 }, requests: 2, error: "output byte limit" },
  { limits: { maxOutputBytes: 4 }, requests: 2, error: "output byte limit" },
]) {
  test(`API joined output preserves ${JSON.stringify(limits)}`, async () => {
    const h = harness(["[1]", "[2]"], { limits });
    const result = await h.run();
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(h.requests, requests);
    if (limits.maxOutputBytes !== undefined) assert.ok(encoder.encode(result.stdout).length <= limits.maxOutputBytes);
  });
}

test("API joined output fits its exact byte budget including brackets and commas", async () => {
  const result = await harness(["[1]", "[2]"], { limits: { maxOutputBytes: 5 } }).run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[1,2]");
});

for (const { name, link, error } of [
  { name: "repeated pages", link: ' <https://api.github.com/probe?per_page=100>; rel="next"', error: "repeated a page" },
  { name: "changed origins", link: '<https://other.example/probe?page=2>; rel="next"', error: "changed HTTP origin" },
]) {
  test(`API joined pagination still rejects ${name}`, async () => {
    let requests = 0;
    const command = createGhCommand({ http: async () => {
      requests++;
      return { status: 200, headers: { link }, body: encoder.encode("[1]") };
    } });
    let stderr = "";
    const result = await command.execute({ command: "gh", args: ["api", "probe", "--paginate"],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(error), stderr);
    assert.equal(requests, 1);
  });
}
