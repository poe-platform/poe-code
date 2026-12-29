import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BenchmarkRecorder } from "./benchmark.js";

// Optional engines are irrelevant to argument validation and stored-run comparison.
// Keep the real comparator and formatter, but fail if the CLI starts a workload.
const script = String.raw`
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/bench-cli.ts') && !specifier.startsWith('node:') && specifier !== './benchmark.js') {
      const names = ['gitCommands', 'RustWasmBash', 'SafeBashE2EHarness',
        'gpgDistributionKey', 'codecInput', 'createLinuxCommandDirectory',
        'linuxCodecs', 'linuxCommands', 'nativePandoc', 'pandocWordSample',
        'linuxEnv', 'linuxMutations', 'observeMutation', 'readZipMembers',
        'resetEffects', 'runLinuxCommand', 'supportsHostPlugins',
        'runStandardBenchmarkSuite'];
      const source = names.map(name => 'export function ' + name +
        '() { throw new Error("unexpected benchmark side effect"); }').join('\n');
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
    }
    return next(specifier, context);
  }
});
process.argv.splice(1, 0, 'bench-cli.ts');
await import('./bench-cli.ts');
`;

for (const mode of [[], ["--linux-commands"]]) {
  for (const [option, value, message] of [
    ["--iterations", "NaN", "iterations must be a positive integer"],
    ["--iterations", "1.5", "iterations must be a positive integer"],
    ["--warmup", "Infinity", "warmup must be a nonnegative integer"],
    ["--warmup", "-1", "warmup must be a nonnegative integer"],
  ]) {
    test(`CLI rejects ${mode.join(" ")} ${option} ${value}`, () => {
      const result = spawnSync(process.execPath, [
        "--import", "tsx", "--input-type=module", "-e", script, "--", ...mode, option!, value!,
      ], {
        cwd: new URL(".", import.meta.url),
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) },
        encoding: "utf8",
      });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(message!), result.stderr);
      assert.ok(!result.stderr.includes("unexpected benchmark side effect"), result.stderr);
    });
  }
}

for (const [description, baselineNames, candidateNames, diagnostic] of [
  ["duplicate baseline", ["copy", "copy"], ["copy"], 'duplicate scenario name "copy" in baseline'],
  ["duplicate candidate", ["copy"], ["copy", "copy"], 'duplicate scenario name "copy" in candidate'],
  ["mismatched names", ["copy"], ["removed"], "different scenarios"],
  ["unique names in reverse order", ["copy", "move"], ["move", "copy"], ""],
] as const) {
  test(`CLI compares stored runs: ${description}`, async (t) => {
    const directory = mkdtempSync(fileURLToPath(new URL(".bench-cli-", import.meta.url)));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const paths: string[] = [];
    for (const [input, names] of [["baseline", baselineNames], ["candidate", candidateNames]] as const) {
      const recorder = new BenchmarkRecorder();
      for (const name of names) {
        await recorder.measureScenario(name, async () => 0, { warmup: 0, iterations: 1 });
      }
      const path = `${directory}/${input}.json`;
      writeFileSync(path, JSON.stringify(recorder.buildRunRecord({ runId: input, label: input })));
      paths.push(path);
    }
    const result = spawnSync(process.execPath, [
      "--import", "tsx", "--input-type=module", "-e", script, "--", "--compare", ...paths,
    ], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) },
      encoding: "utf8",
    });

    if (diagnostic) {
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes("Geometric Mean Speedup (p50)"), result.stdout);
      assert.ok(result.stdout.includes("| general | copy |"), result.stdout);
      assert.ok(result.stdout.includes("| general | move |"), result.stdout);
    }
  });
}
