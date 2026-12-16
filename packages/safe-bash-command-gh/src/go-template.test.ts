import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateGoTemplate, formatCommandOutput, formatCommandOutputSync } from "./template.js";

// Go text/template and cli/go-gh v2 time helpers (gh v2.67.0 contract).
const cases: Array<[string, unknown, string, string]> = [
  ["printf and a piped argument", { title: "Fix", number: 7 }, '{{printf "%s #%v" .title .number | printf "[%s]"}}', '[Fix #7]'],
  ["printf width, precision and quoting", {}, '{{printf "%04d %.2f %q %%" 7 1.25 "a|b"}}', '0007 1.25 "a|b" %'],
  ["quoted pipeline separator", { values: ["a", "b"] }, '{{join "|" .values | upper}}', 'A|B'],
  ["raw quoted separator and escapes", {}, '{{`a|b\\n`}} {{"x\\ny"}}', 'a|b\\n x\ny'],
  ["nested function calls", { title: "Fix" }, '{{printf "%s|%v" (printf "[%s]" .title) (len .title)}}', '[Fix]|3'],
  ["map iteration is key sorted", { z: "last", a: "first" }, '{{range $key, $value := .}}{{$key}}={{$value}};{{else}}empty{{end}}', 'a=first;z=last;'],
  ["map values become dot", { z: "last", a: "first" }, '{{range .}}{{.}};{{end}}', 'first;last;'],
  ["array range remains supported", ["a", "b"], '{{range $i, $v := .}}{{$i}}={{$v}};{{end}}', '0=a;1=b;'],
  ["empty map range", {}, '{{range .}}bad{{else}}empty{{end}}', 'empty'],
  ["Go time layout", { date: "2024-02-03T16:05:06Z" }, '{{timefmt "Mon, 02 Jan 2006 15:04:05 MST" .date}}', 'Sat, 03 Feb 2024 16:05:06 UTC'],
  ["time layout retains the offset", {}, '{{"2024-02-03T16:05:06+05:30" | timefmt "2006-01-02 3:04PM Z07:00"}}', '2024-02-03 4:05PM +05:30'],
  ["time fractional seconds", {}, '{{timefmt "15:04:05.000000000" "2024-02-03T16:05:06.123456789Z"}}', '16:05:06.123456789'],
  ["builtins and gh string helpers", { title: "Fix" }, '{{if and (hasPrefix "F" .title) (contains "ix" .title)}}{{index . "title"}}{{end}}', 'Fix'],
  ["existing table rendering", [{ title: "Fix" }], '{{range .}}{{tablerow .title}}{{end}}{{tablerender}}', 'Fix\n'],
];
for (const [name, data, template, expected] of cases) {
  test(name, () => assert.equal(evaluateGoTemplate(data, template), expected));
}

test("timeago follows gh minute/hour/day/month/year thresholds", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2024-02-03T16:05:06Z"));
  for (const [seconds, expected] of [[-60, "just now"], [30, "just now"], [60, "1 minute ago"], [120, "2 minutes ago"], [3600, "1 hour ago"], [86400, "1 day ago"], [2592000, "1 month ago"], [31536000, "1 year ago"]] as const) {
    const date = new Date(Date.now() - seconds * 1000).toISOString();
    assert.equal(evaluateGoTemplate({ date }, '{{timeago .date}}'), expected);
  }
});

for (const template of ['{{missing "x"}}', '{{missing}}', '{{timefmt "2006" "bad"}}', '{{timeago "bad"}}', '{{join "unterminated}}', '{{range "bad"}}{{.}}{{end}}']) {
  test(`invalid template fails: ${template}`, () => assert.throws(() => evaluateGoTemplate({}, template)));
}

test("sync and async JSON formatters use the corrected template evaluator", async () => {
  const options = { data: { title: "Fix", body: "hidden" }, availableFields: ["title", "body"], jsonFlag: "title", templateFlag: '{{printf "%s|%s" .title "ok"}}' };
  assert.deepEqual(formatCommandOutputSync(options), { handled: true, output: 'Fix|ok\n' });
  assert.equal(await formatCommandOutput({ ...options, signal: new AbortController().signal }), 'Fix|ok\n');
});

test("quoted closing delimiters remain string content", () => {
  assert.equal(evaluateGoTemplate({}, '{{printf "a|}}|%s" "b"}}'), 'a|}}|b');
});

test("formatting errors and output limits reach the command result", async () => {
  const { createGhCommand, createGitHubBackend } = await import("./index.js");
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs/core");
  const backend = createGitHubBackend();
  const fs = createMemoryFuseFileSystem();
  const before = structuredClone(backend.config);
  const requests: string[] = [];
  const command = createGhCommand({ backend, limits: { maxOutputBytes: 32 }, http: async request => {
    requests.push(request.method);
    return { status: 200, headers: {}, body: new TextEncoder().encode('{"title":"Fix","date":"2024-02-03T16:05:06Z"}') };
  } });
  try {
    for (const [template, output, error] of [
      ['{{printf "%s|%s" .title (timefmt "2006-01-02" .date)}}', 'Fix|2024-02-03\n', ''],
      ['{{unsupported .title}}', '', 'not defined'],
      ['{{printf "%40s" .title}}', '', 'output byte limit'],
      ['{{printf "%1000000000s" .title}}', '', 'width or precision exceeds limit'],
    ]) {
      let stdout = '', stderr = '';
      const result = await command.execute({ command: "gh", args: ["api", "repos/owner/repo", "--template", template!], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () { yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, error ? 1 : 0, stderr);
      assert.equal(stdout, output);
      if (error) assert.ok(stderr.includes(error), stderr);
      else assert.equal(stderr, '');
    }
    assert.deepEqual(requests, ['GET', 'GET', 'GET', 'GET']);
    assert.deepEqual(backend.config, before);
  } finally { await fs.destroy(); }
});

test("timefmt handles numeric UTC offsets, day of year and trimmed fractions", () => {
  assert.equal(evaluateGoTemplate({}, '{{timefmt "Z07:00 MST 002 .999" "2024-02-03T16:05:06.120+00:00"}}'), 'Z UTC 034 .12');
  for (const date of ['2024-02-30T16:05:06Z', '2024-02-03', '2024-02-03T25:05:06Z']) {
    assert.throws(() => evaluateGoTemplate({ date }, '{{timefmt "2006" .date}}'));
  }
});
