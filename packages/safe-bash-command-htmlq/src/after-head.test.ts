import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { CommandContext } from "safe-bash-contracts/command";
import { htmlq } from "./command.js";
import { htmlqBytes } from "./behavior.js";
import { evalSyncHtmlq } from "./sync.js";
import { HtmlBudget, type HtmlLimits, type HtmlOptions } from "./contracts.js";
import { parseHtml } from "./tree.js";
import { serializeHtml } from "./serializer.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const input = '<head></head> <meta name=x><title>T</title> <body>A';

// Recorded html5ever 0.26.0 AfterHead behavior.
const cases = [
  { input, html: '<html><head><meta name="x"><title>T</title></head>  <body>A</body></html>', text: 'T\n' },
  { input: '<head></head> <body>X</body>', html: '<html><head></head> <body>X</body></html>', text: '\n' },
  { input: '<head></head><meta name=x><body>A', html: '<html><head><meta name="x"></head><body>A</body></html>', text: '\n' },
  { input: '<head></head><title>T</title><body>A', html: '<html><head><title>T</title></head><body>A</body></html>', text: 'T\n' },
  { input: '<head></head> \tA<body id=x>B<body class=y>C', html: '<html><head></head> \t<body id="x" class="y">ABC</body></html>', text: '\n' },
  { input: '<head></head><!--a--><title>T</title><!--b--><p>A</p>', html: '<html><head><title>T</title></head><!--a--><!--b--><body><p>A</p></body></html>', text: 'T\n' },
  { input: '<head></head> <meta name=x>', html: '<html><head><meta name="x"></head> <body></body></html>', text: '\n' },
  { input: '<head></head><style>b{}</style><script>S</script><link href=x> <body>A', html: '<html><head><style>b{}</style><script>S</script><link href="x"></head> <body>A</body></html>', text: 'b{}S\n' },
  { input: '<head></head></div><head><meta name=x>A', html: '<html><head><meta name="x"></head><body>A</body></html>', text: '\n' },
  { input: '<head></head><body>A<meta name=x><title>T</title>', html: '<html><head></head><body>A<meta name="x"><title>T</title></body></html>', text: '\n' },
  { input: '<head></head><template><body id=x></template><body>A', html: '<html><head><template></template></head><body>A</body></html>', text: '\n' },
  { input: '<head></head><noscript>N</noscript>', html: '<html><head></head><body><noscript>N</noscript></body></html>', text: '\n' },
  { input: '<head></head> ', html: '<html><head></head> <body></body></html>', text: '\n' },
  { input: '<head><title>T</title></head><body><p>A</p>', html: '<html><head><title>T</title></head><body><p>A</p></body></html>', text: 'T\n' }
];

async function* chunks(value: string, size: number) {
  const bytes = encoder.encode(value);
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.subarray(offset, offset + size);
}

for (const implementation of ["memory", "stored"] as const) {
  test(`${implementation} after-head parsing preserves exact limits and releases input and storage`, async t => {
    let storageClosed = 0;
    const close = PagedStorage.prototype.close;
    t.mock.method(PagedStorage.prototype, "close", async function (this: PagedStorage) {
      await close.call(this);
      storageClosed++;
    });
    for (const fixture of [cases[0]!]) {
      for (const size of [1, fixture.input.length]) {
        const run = async (limits: Partial<HtmlLimits> = {}, abort = false) => {
          const closedBefore = storageClosed;
          const controller = new AbortController();
          const options: HtmlOptions = { signal: controller.signal, limits };
          const budget = new HtmlBudget(options);
          let returned = 0, consumed = 0, released = 0, opened = 0;
          const fs = createMemoryFuseFileSystem();
          const guarded = { ...fs,
            async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
              opened++;
              return fs.createAnonymous!(...args);
            },
            async release(...args: Parameters<typeof fs.release>) {
              released++;
              return fs.release(...args);
            }
          };
          const source = (async function* () {
            try {
              for await (const bytes of chunks(fixture.input, size)) {
                consumed += bytes.length;
                if (abort && consumed >= fixture.input.indexOf("<title>") + 7)
                  controller.abort(new Error("cancel after-head parsing"));
                yield bytes;
              }
            } finally { returned++; }
          })();
          let output = "", error: unknown, accounting;
          try {
            if (implementation === "memory") {
              const root = await parseHtml(source, options);
              output = serializeHtml(root, options);
              accounting = budget.snapshot();
            } else {
              const result = await htmlq({
                command: "htmlq", args: [], cwd: "/", env: {}, fs: guarded,
                signal: controller.signal, stdin: source,
                stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
                stderr: { async write() {} }
              } as unknown as CommandContext, { argv: ["html"], limits });
              error = result.error;
              assert.equal(result.exitCode, error ? 1 : 0);
              accounting = result.accounting;
            }
          } catch (caught) { error = caught; }
          assert.equal(returned, consumed > 0 ? 1 : 0);
          assert.equal(released, opened);
          assert.equal(storageClosed - closedBefore, implementation === "stored" ? 1 : 0);
          assert.deepEqual(await readFuseDirectory(fs, "/"), []);
          return { output, error, accounting, consumed };
        };
        const measured = await run();
        assert.equal(measured.error, undefined);
        assert.equal(measured.output, implementation === "memory"
          ? fixture.html : `${fixture.html}\n`);
        t.diagnostic(`${fixture.input}, chunk=${size}: ${JSON.stringify(measured.accounting)}`);
        for (const resource of Object.keys(measured.accounting!) as (keyof HtmlLimits)[]) {
          const limit = measured.accounting![resource];
          const exact = await run({ [resource]: limit });
          assert.equal(exact.error, undefined, resource);
          assert.equal(exact.output, measured.output, resource);
          if (limit === 0) continue;
          const below = await run({ [resource]: limit - 1 });
          assert.ok(below.error, resource);
          assert.equal((below.error as { code: string }).code, "E_LIMIT", resource);
          assert.equal((below.error as { resource: string }).resource, resource);
        }
        const early = await run({ nodes: 5 });
        assert.equal((early.error as { code: string }).code, "E_LIMIT");
        if (size === 1) assert.ok(early.consumed < fixture.input.length);
        const cancelled = await run({}, true);
        assert.ok(cancelled.error);
        if (size === 1) assert.ok(cancelled.consumed < fixture.input.length);
        assert.equal((cancelled.error as { code?: string; message: string })[implementation === "memory" ? "code" : "message"],
          implementation === "memory" ? "E_CANCELLED" : "cancel after-head parsing");
      }
    }
  });
}

for (const implementation of ["sync", "async", "stored"] as const) {
  test(`${implementation} preserves the after-head phase and creates one body`, async () => {
    for (const fixture of cases) {
      for (const [argv, expected] of [
        [["head", "-t"], fixture.text],
        [["html"], `${fixture.html}\n`]
      ] as const) {
        if (implementation === "sync") {
          assert.equal(evalSyncHtmlq(encoder.encode(fixture.input), argv), expected, fixture.input);
          continue;
        }
        for (const size of [1, fixture.input.length]) {
          let output = "";
          const signal = new AbortController().signal;
          if (implementation === "async") {
            for await (const bytes of htmlqBytes(chunks(fixture.input, size), argv, { signal }))
              output += decoder.decode(bytes);
          } else {
            const fs = createMemoryFuseFileSystem();
            const result = await htmlq({
              command: "htmlq", args: [], cwd: "/", env: {}, fs, signal,
              stdin: chunks(fixture.input, size),
              stdout: { async write(bytes: Uint8Array) { output += decoder.decode(bytes); } },
              stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
            } as unknown as CommandContext, { argv });
            assert.equal(result.exitCode, 0);
            assert.deepEqual(await readFuseDirectory(fs, "/"), []);
          }
          assert.equal(output, expected, fixture.input);
        }
      }
    }
  });
}
