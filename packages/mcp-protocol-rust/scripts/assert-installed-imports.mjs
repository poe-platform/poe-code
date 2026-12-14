import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Resolve emitted entries in a fresh process, denying ambient workspace dependencies.
export function assertInstalledImports(packageRoot, entries) {
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { isBuiltin, registerHooks } from 'node:module';
    const root = ${JSON.stringify(packageRoot.href)};
    const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(new URL('dist/', root).href)
          && !isBuiltin(specifier) && !specifier.startsWith('.') && !specifier.startsWith('#')) {
        assert.ok(dependencies.some(name => specifier === name || specifier.startsWith(name + '/')),
          context.parentURL + ': undeclared runtime dependency ' + specifier);
      }
      return nextResolve(specifier, context);
    }});
    for (const entry of ${JSON.stringify(entries)}) await import(new URL(entry, root));
  `], { encoding: "utf8", timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}
