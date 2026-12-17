import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const scenarios = [
  { name: "default TypeScript", options: {}, backend: "", forceNative: "", extended: true },
  { name: "minimal TypeScript", options: { includeExtendedCommands: false }, backend: "", forceNative: "", extended: false },
  { name: "native Rust", options: {}, backend: "rust", forceNative: "", extended: false },
  { name: "Rust companion", options: { backend: "rust" }, backend: "", forceNative: "0", extended: true },
  { name: "minimal Rust companion", options: { backend: "rust", includeExtendedCommands: false }, backend: "", forceNative: "0", extended: false },
  { name: "explicit TypeScript overrides Rust environment", options: { backend: "typescript" }, backend: "rust", forceNative: "1", extended: true },
];

for (const scenario of scenarios) {
  test(`harness loads extended plugins only when needed: ${scenario.name}`, () => {
    const output = execFileSync(process.execPath, [
      "--import", "tsx", "--input-type=module", "--eval", `
        import assert from "node:assert/strict";
        import { registerHooks } from "node:module";
        const extendedImports = new Set();
        registerHooks({
          resolve(specifier, context, nextResolve) {
            if (specifier.startsWith("@poe-platform/safe-bash/commands/") ||
                specifier === "@poe-platform/safe-bash/install") {
              extendedImports.add(specifier);
            }
            return nextResolve(specifier, context);
          },
        });
        const { SafeBashE2EHarness, sb } = await import(${JSON.stringify(new URL("./index.ts", import.meta.url).href)});
        assert.deepEqual([...extendedImports], [], "public import must defer extended plugins");
        const options = ${JSON.stringify(scenario.options)};
        const extended = ${scenario.extended};
        const h = await SafeBashE2EHarness.create(options);
        try {
          const rust = (options.backend ?? process.env.SAFE_BASH_E2E_BACKEND) === "rust";
          assert.equal(h.shell instanceof sb.Shell, !rust);
          if (rust) assert.equal(h.shell.forceNative, process.env.SAFE_BASH_E2E_FORCE_NATIVE !== "0");
          assert.equal(extendedImports.has("@poe-platform/safe-bash/commands/xz"), extended);
          assert.equal(extendedImports.has("@poe-platform/safe-bash/install"), extended);
          if (!extended) assert.deepEqual([...extendedImports], []);
          for (let i = 0; i < 5; i++) {
            await h.expectOk("printf 'b\\na\\n' | sort", "a\\nb\\n");
          }
          if (extended) {
            await h.expectOk("printf 'roundtrip' | xz | xz -d", "roundtrip");
          }
        } finally {
          await h.dispose();
        }
        let setups = 0;
        const overridden = await SafeBashE2EHarness.create({
          ...options,
          plugins: [{
            name: "override-xz",
            setup(host) {
              setups++;
              host.commands.register({
                name: "xz",
                async execute(ctx) {
                  await sb.writeText(ctx.stdout, "user override\\n");
                  return { exitCode: 0 };
                },
              }, { replace: true });
            },
          }],
        });
        try {
          await overridden.expectOk("xz", "user override\\n");
          assert.equal(setups, 1);
          if (!extended) assert.deepEqual([...extendedImports], []);
        } finally {
          await overridden.dispose();
        }
      `,
    ], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
        SAFE_BASH_E2E_BACKEND: scenario.backend,
        SAFE_BASH_E2E_FORCE_NATIVE: scenario.forceNative,
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(output, "");
  });
}
