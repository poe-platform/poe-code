import assert from "node:assert/strict";
import { build, transform } from "esbuild";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { maxBatchCases } from "./model.js";
import type { BatchRequest, ChildRequest, Observation, ScriptOutcome, StressCase } from "./model.js";
import { isolatedSpawn } from "./process.js";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const hardDeadlineMs = 5000;
const maxBuffer = 1024 * 1024;

function environment(home: string): NodeJS.ProcessEnv {
  return { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: home, LANG: "C", LC_ALL: "C", TZ: "UTC" };
}

function checkChild(result: { error?: Error | undefined; signal: NodeJS.Signals | null; status: number | null }, label: string): void {
  assert.equal(result.error, undefined, `${label}: ${result.error?.message}`);
  assert.equal(result.signal, null, `${label}: killed by ${result.signal}`);
  assert.notEqual(result.status, null, `${label}: no exit status`);
}

export async function compileShellProbe(entry: string): Promise<string> {
  const bundled = await build({
    entryPoints: [entry],
    banner: { js: `process.argv[1] = ${JSON.stringify(entry)};` },
    bundle: true, packages: "external", platform: "node", format: "esm", target: "es2022", write: false,
    minify: true, keepNames: true,
    resolveExtensions: [".tsx", ".ts", ".jsx", ".js", ".mjs", ".css", ".json"],
    plugins: [{
      name: "preserve-source-module-urls",
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, async args => {
          const source = readFileSync(args.path, "utf8");
          if (!source.includes("import.meta.url")) return undefined;
          const result = await transform(source, { loader: "ts", format: "esm", target: "es2022",
            define: { "import.meta.url": JSON.stringify(pathToFileURL(args.path).href) } });
          return { contents: result.code, loader: "js" };
        });
      },
    }],
  });
  return bundled.outputFiles[0]!.text;
}

let virtualProgram: Promise<string> | undefined;
async function executeVirtual(request: ChildRequest | BatchRequest) {
  const program = await (virtualProgram ??= compileShellProbe(fileURLToPath(new URL("./virtual-child.ts", import.meta.url))));
  const result = await isolatedSpawn(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-", "--request-fd=3"], {
    cwd: root, env: environment(tmpdir()), input: program, extraInput: JSON.stringify(request),
    timeout: hardDeadlineMs, maxBuffer,
  });
  const name = request.kind === "batch" ? request.fixtures.map(fixture => fixture.name).join(", ") : request.fixture?.name ?? request.probe;
  const context = name ?? request.kind;
  checkChild(result, context);
  assert.equal(result.status, 0, `${context}\n${result.stderr}\n${result.stdout}`);
  assert.equal(result.stderr.toString(), "", `${context}: unexpected child stderr`);
  return { value: JSON.parse(result.stdout.toString()) as unknown };
}

export async function runVirtual(request: ChildRequest): Promise<Observation | { passed: string }> {
  const { value } = await executeVirtual(request);
  assert.ok(value && typeof value === "object" && ("exitCode" in value || "passed" in value));
  return value as Observation | { passed: string };
}

export async function runVirtualBatch(fixtures: readonly StressCase[]) {
  assert.ok(fixtures.length > 0 && fixtures.length <= maxBatchCases, `Virtual batch requires 1..${maxBatchCases} cases`);
  const { value } = await executeVirtual({ kind: "batch", fixtures });
  assert.ok(Array.isArray(value), "Virtual batch must return an outcome array");
  assert.equal(value.length, fixtures.length, "Virtual batch must return every case outcome");
  for (const [index, outcome] of value.entries()) {
    assert.equal(outcome.name, fixtures[index]!.name, "Virtual batch case order/name mismatch");
    assert.ok(outcome.status === "fulfilled" || outcome.status === "rejected", "Invalid virtual batch outcome");
    if (outcome.status === "fulfilled") assert.ok(outcome.observation && "exitCode" in outcome.observation, `Missing observation: ${outcome.name}`);
    else assert.equal(typeof outcome.error, "string", `Missing failure: ${outcome.name}`);
  }
  return { outcomes: value as ScriptOutcome[] };
}

export async function runVirtualScript(fixture: StressCase): Promise<Observation> {
  const result = await runVirtual({ kind: "script", fixture });
  assert.ok("exitCode" in result);
  return result;
}
