import { pathToFileURL } from "node:url";
import { manifest, publishedEntry } from "../../scripts/safe-bash-published.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry, type CommandDefinition, type VirtualShellPlugin } from "@poe-platform/safe-bash";

const entries = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
  .filter(name => name.startsWith("safe-bash-command-"))
  .map(name => ({ name }));
const commands = await Promise.all(entries.map(async entry => ({
  ...entry,
  api: await import(/* @vite-ignore */ pathToFileURL(publishedEntry(entry.name, ".", "node")).href)
})));

const documentEngines: Record<string, { replace?: boolean; engine: { execute(): Promise<{ exitCode: number; stdout: Uint8Array; stderr: Uint8Array }> } }> = Object.fromEntries(
  ["safe-bash-command-docx", "safe-bash-command-pptx"].map(name => [name, {
    engine: { async execute() { return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() }; } }
  }])
);

describe.each(commands)("$name public command contract", ({ name, api }) => {
  const stem = name.slice("safe-bash-command-".length).replace(/-wasm$/, "");
  const words = stem.split("-");
  const title = stem === "openscad" ? "OpenScad" : words.map(word => word[0]!.toUpperCase() + word.slice(1)).join("");
  const pluginName = title[0]!.toLowerCase() + title.slice(1);

  const requiredOptions = documentEngines[name];
  if (requiredOptions) {
    it("accepts the default document engine and validates explicit engines for every factory", () => {
      for (const factory of [`create${title}Command`, `create${title}Commands`, `${pluginName}Commands`]) {
        expect(() => api[factory]()).not.toThrow();
        expect(() => api[factory]({})).not.toThrow();
        expect(() => api[factory]({ engine: {} })).toThrow("explicit");
      }
    });
  }

  it("creates a command, its collection, and a matching plugin with required capabilities", async () => {
    if (name === "safe-bash-command-playwright-cli") {
      const cli = api.createPlaywrightCli();
      expect(cli.plugin.setup).toBeTypeOf("function");
      for (const replace of [undefined, false, true]) {
        const registry = new CommandRegistry();
        const register = vi.spyOn(registry, "register");
        await api.createPlaywrightCli(replace === undefined ? undefined : { replace }).plugin.setup({
          commands: registry,
          use: vi.fn(),
          registerFileSystem: vi.fn()
        });
        expect(register.mock.calls.map(([command]) => command.name)).toEqual(["playwright-cli"]);
        expect(register.mock.calls[0]?.[1]?.replace ?? false).toBe(replace ?? false);
      }
      return;
    }
    if (name === "safe-bash-command-python" || name === "safe-bash-command-fontconfig-wasm") {
      const collection: readonly CommandDefinition[] = api[`create${title}Commands`]();
      const plugin: VirtualShellPlugin = api[`${pluginName}Commands`]();
      const names = stem === "python" ? ["python", "python3"] : ["fc-list", "fc-match", "fc-scan", "fc-query", "fc-cache", "fc-pattern"];
      expect(collection.map((command) => command.name)).toEqual(names);
      const registry = new CommandRegistry();
      const register = vi.spyOn(registry, "register");
      await plugin.setup({ commands: registry, use: vi.fn(), registerFileSystem: vi.fn() });
      expect(register.mock.calls.map(([command]) => command.name)).toEqual(names);
      for (const [command] of register.mock.calls) expect(command.execute).toBeTypeOf("function");
      return;
    }
    if (name === "safe-bash-command-safejs") {
      expect(api.createSafeJsCommands).toBeTypeOf("function");
      expect(api.SafeJsCommandLimitError).toBeTypeOf("function");
      return;
    }
    const single: CommandDefinition = api[`create${title}Command`](requiredOptions);
    const collection: readonly CommandDefinition[] = api[`create${title}Commands`](requiredOptions);
    const plugin: VirtualShellPlugin = api[`${pluginName}Commands`](requiredOptions);
    expect(single.name).not.toBe("");
    expect(single.execute).toBeTypeOf("function");
    expect(collection.length).toBeGreaterThan(0);
    expect(collection.map((command) => command.name)).toContain(single.name);
    expect(new Set(collection.map((command) => command.name)).size).toBe(collection.length);

    for (const options of [requiredOptions, { ...requiredOptions }, { ...requiredOptions, replace: true }]) {
      const registry = new CommandRegistry();
      const register = vi.spyOn(registry, "register");
      await (options === undefined ? plugin : api[`${pluginName}Commands`](options)).setup({
        commands: registry,
        use: vi.fn(),
        registerFileSystem: vi.fn()
      });
      expect(register.mock.calls.map(([command]) => command.name)).toEqual(
        collection.map((command) => command.name)
      );
      for (const [command, settings] of register.mock.calls) {
        expect(command.execute).toBeTypeOf("function");
        expect(settings?.replace ?? false).toBe(options?.replace ?? false);
      }
    }
  });
});
