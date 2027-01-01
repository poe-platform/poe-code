import assert from "node:assert/strict";
import { test } from "node:test";
import { executionCommands } from "../../src/commands/execution.js";
import { toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { getEnvironmentValue, setEnvironmentValue, shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// Recorded GNU xargs behavior: slot assignment replaces only the named binding.
const values = {
  FF: [255], CONTINUATION: [128], OVERLONG: [192, 128], MIXED: [65, 255, 195, 169, 128],
  EMPTY: [], ASCII: [97], UTF8: [195, 169, 240, 159, 152, 128], REPLACEMENT: [239, 191, 189],
};

for (const route of ["fallback", "invoke"]) {
  for (const option of [[], ["--process-slot-var=SLOT"], ["--process-slot-var", "SLOT"], ["--process-slot-var=FF"]]) {
    test(`xargs preserves owned environment values through ${route}: ${option.join(" ") || "no slot"}`, async () => {
      const env: Record<string, string> = { SLOT: "parent", TEXT: "�" };
      for (const [name, bytes] of Object.entries(values)) setEnvironmentValue(env, name, shellValueFromBytes(Uint8Array.from(bytes)));
      const originals = Object.keys(values).map(name => getEnvironmentValue(env, name));
      const slotName = option.length ? option[0]!.endsWith("=FF") ? "FF" : "SLOT" : undefined;
      const children: Record<string, string>[] = [];
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let started!: () => void;
      const concurrent = new Promise<void>(resolve => { started = resolve; });
      let settled = false;
      const child = async (args: readonly string[], inherited: Record<string, string>) => {
        children.push(inherited);
        if (args[0] === "one") await concurrent;
        if (args[0] === "two") { started(); await held; }
        return { exitCode: args[0] === "three" ? 42 : 0 };
      };
      const context: CommandContext = {
        command: "xargs", args: ["-P2", "-n1", ...option, "capture"], env, cwd: "/",
        fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: toByteSource("one two three"),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write() { assert.fail("unexpected stderr"); } },
        ...(route === "invoke" ? { invoke: async (_name, args, options) => child(args, options!.env!) } satisfies Partial<CommandContext> : {}),
      };
      const xargs = executionCommands(context => {
        assert.equal(route, "fallback");
        return child(context.args, context.env);
      }).find(command => command.name === "xargs")!;
      const running = Promise.resolve(xargs.execute(context));
      void running.then(() => { settled = true; }, () => { settled = true; });
      try {
        for (let turn = 0; turn < 1000 && children.length < 3 && !settled; turn++) await Promise.resolve();
        assert.equal(children.length, 3);
        assert.equal(settled, false, "xargs must drain the held child");
        if (slotName) assert.deepEqual(children.map(child => getEnvironmentValue(child, slotName)), ["0", "1", "0"]);
        for (const inherited of children) {
          assert.equal(inherited.TEXT, "�");
          if (slotName) assert.notEqual(inherited, env);
          else assert.equal(inherited, env);
          for (const [index, [name, bytes]] of Object.entries(values).entries()) {
            if (name === slotName) continue;
            const value = getEnvironmentValue(inherited, name)!;
            assert.equal(value, originals[index], name);
            assert.deepEqual([...shellValueBytes(value)], bytes, name);
          }
        }
        if (slotName) {
          children[0]!.MIXED = "child";
          assert.equal(getEnvironmentValue(children[1]!, "MIXED"), getEnvironmentValue(env, "MIXED"));
        }
        for (const [index, name] of Object.keys(values).entries()) assert.equal(getEnvironmentValue(env, name), originals[index]);
        assert.equal(env.SLOT, "parent");
      } finally { started(); release(); await running; }
      assert.equal((await running).exitCode, 123);
    });
  }
}
