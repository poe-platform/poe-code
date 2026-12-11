import { createMemoryFuseFileSystem, mkdirFusePath, statFusePath } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const backing = createMemoryFuseFileSystem();
await mkdirFusePath(backing, "/existing", { mode: 0o755 });
const calls = [];
const fs = new Proxy(backing, {
  get(target, property) {
    if (property === "lookup") return async (...args) => {
      const entry = await target.lookup(...args);
      return new TextDecoder().decode(args[1]) === "existing" ? { ...entry, attr: { ...entry.attr, implicitDirectory: true } } : entry;
    };
    if (property === "getattr") return async (...args) => {
      const attr = await target.getattr(...args);
      return { ...attr, implicitDirectory: attr.type === "directory" && args[0] !== target.root };
    };
    if (property === "mkdir") return async (parent, name, mode, options) => {
      calls.push({ name, mode, options });
      return target.lookup(parent, name, options);
    };
    const value = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
const shell = new Shell({ fs }).use(agentCommands());
try {
  const result = await shell.exec("mkdir -pv -m700 /existing");
  if (result.exitCode !== 0 || result.stdout !== "" || result.stderr !== "") {
    throw new Error(`Existing implicit mkdir changed command output: ${JSON.stringify(result)}`);
  }
  // Materializing an existing directory preserves its mode instead of applying -m.
  if (calls.length !== 1 || new TextDecoder().decode(calls[0].name) !== "existing" || calls[0].options.materialize !== true || calls[0].mode !== 0o755) {
    throw new Error("Existing implicit mkdir did not materialize exactly once with its existing mode");
  }
  if (((await statFusePath(backing, "/existing")).mode & 0o777) !== 0o755) throw new Error("Existing mkdir changed permissions");
} finally { await shell.dispose(); }
