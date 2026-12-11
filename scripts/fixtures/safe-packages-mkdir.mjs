import { createMemoryFuseFileSystem, statFusePath } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const backing = createMemoryFuseFileSystem();
const existing = await backing.mkdir(backing.root, new TextEncoder().encode("existing"), 0o755);
let implicit = true;
const calls = [];
const fs = new Proxy(backing, {
  get(target, property) {
    if (property === "lookup") return async (...args) => {
      const entry = await target.lookup(...args);
      return entry.ino === existing.ino ? { ...entry, attr: { ...entry.attr, implicitDirectory: implicit } } : entry;
    };
    if (property === "getattr") return async (...args) => {
      const attr = await target.getattr(...args);
      return args[0] === existing.ino ? { ...attr, implicitDirectory: implicit } : attr;
    };
    if (property === "getattr") return async (...args) => {
      const attr = await target.getattr(...args);
      return { ...attr, implicitDirectory: attr.type === "directory" && args[0] !== target.root };
    };
    if (property === "mkdir") return async (parent, name, mode, options) => {
      calls.push({ name, mode, options });
      const entry = await target.lookup(parent, name, options);
      if (entry.ino === existing.ino) implicit = false;
      return entry;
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
  const repeated = await shell.exec("mkdir -pv -m700 /existing");
  if (repeated.exitCode !== 0 || repeated.stdout !== "" || repeated.stderr !== "" || calls.length !== 1) {
    throw new Error("Repeated mkdir changed an already materialized directory");
  }
} finally {
  await shell.dispose();
  await backing.forget(existing.ino, 1);
  await backing.destroy();
}
