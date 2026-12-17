import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Optional engines are irrelevant to argument validation. Fail if the CLI
// starts a workload or writes a report instead of rejecting invalid counts.
const script = String.raw`
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/bench-cli.ts') && !specifier.startsWith('node:')) {
      const names = ['gitCommands', 'RustWasmBash', 'SafeBashE2EHarness',
        'gpgDistributionKey', 'codecInput', 'createLinuxCommandDirectory',
        'linuxCodecs', 'linuxCommands', 'nativePandoc', 'pandocWordSample',
        'linuxEnv', 'linuxMutations', 'observeMutation', 'readZipMembers',
        'resetEffects', 'runLinuxCommand', 'supportsHostPlugins',
        'compareBenchmarkRuns', 'formatComparisonMarkdown',
        'saveBenchmarkRunToDirectory', 'runStandardBenchmarkSuite'];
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
