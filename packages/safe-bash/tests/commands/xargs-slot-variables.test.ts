import assert from "node:assert/strict";
import test from "node:test";
import { executionCommands } from "../../src/commands/execution.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/shell.js";
import { fixture } from "./helpers.js";

// Recorded GNU findutils 4.9.0 / 4.10.0 results. An empty inherited value
// must become absent, and only the last supplied name receives the slot.
const cases: { names: string[]; env: Record<string, string>; child: Record<string, string>; stdout: string }[] = [
  { names: ["RAW", "SLOT"], env: { RAW: "kept", SLOT: "old" }, child: { SLOT: "0" }, stdout: "RAW=unset SLOT=0 KEEP=unset\n" },
  { names: ["SLOT", "RAW"], env: { RAW: "kept", SLOT: "old" }, child: { RAW: "0" }, stdout: "RAW=0 SLOT=unset KEEP=unset\n" },
  { names: ["RAW", "SLOT", "RAW"], env: { RAW: "kept", SLOT: "old" }, child: { RAW: "0" }, stdout: "RAW=0 SLOT=unset KEEP=unset\n" },
  { names: ["RAW", "SLOT", "KEEP"], env: { RAW: "kept", SLOT: "old", KEEP: "saved" }, child: { KEEP: "0" }, stdout: "RAW=unset SLOT=unset KEEP=0\n" },
  { names: ["RAW", "RAW"], env: { RAW: "kept", SLOT: "old" }, child: { RAW: "0", SLOT: "old" }, stdout: "RAW=0 SLOT=old KEEP=unset\n" },
  { names: ["RAW", "SLOT"], env: {}, child: { SLOT: "0" }, stdout: "RAW=unset SLOT=0 KEEP=unset\n" },
  { names: ["RAW", "SLOT", "KEEP"], env: { RAW: "", SLOT: "", KEEP: "" }, child: { KEEP: "0" }, stdout: "RAW=unset SLOT=unset KEEP=0\n" },
  { names: ["RAW", "SLOT", "RAW"], env: { RAW: "", KEEP: "saved" }, child: { RAW: "0", KEEP: "saved" }, stdout: "RAW=0 SLOT=unset KEEP=saved\n" },
];

for (const entry of cases) for (const attached of [true, false]) {
  const args = entry.names.flatMap(name => attached ? [`--process-slot-var=${name}`] : ["--process-slot-var", name]);
  const label = `${args.join(" ")} inherited ${JSON.stringify(entry.env)}`;

  for (const invoke of [false, true]) test(`xargs slot names via ${invoke ? "invoke" : "fallback"}: ${label}`, async () => {
    const env = { ...entry.env, OTHER: "untouched" };
    const children: CommandContext["env"][] = [];
    const capture = (childEnv: CommandContext["env"]) => { children.push(childEnv); return { exitCode: 0 }; };
    const xargs = executionCommands(context => {
      assert.equal(invoke, false, "invoke must take precedence over the fallback");
      return capture(context.env);
    }).find(command => command.name === "xargs")!;
    const stdout: number[] = [];
    const stderr: number[] = [];
    const result = await xargs.execute({
      command: "xargs", args: [...args, "-n1", "capture"], env, cwd: "/work", fs: await fixture(),
      signal: new AbortController().signal, stdin: toByteSource("one two\n"),
      stdout: { async write(bytes) { stdout.push(...bytes); } },
      stderr: { async write(bytes) { stderr.push(...bytes); } },
      ...(invoke ? { invoke: async (_command, _args, options) => {
        assert.equal(options!.replaceEnv, true);
        return capture(options!.env!);
      } } satisfies Partial<CommandContext> : {}),
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
    assert.deepEqual(children, [{ ...entry.child, OTHER: "untouched" }, { ...entry.child, OTHER: "untouched" }]);
    assert.notEqual(children[0], children[1]);
    assert.notEqual(children[0], env);
    assert.deepEqual(env, { ...entry.env, OTHER: "untouched" });
  });

  test(`Shell xargs slot names: ${label}`, async () => {
    const fs = await fixture({ input: "x\n" });
    const shell = new Shell({ fs, env: entry.env }).use(printfCommands());
    for (const command of executionCommands(() => assert.fail("Shell must invoke the child"))) shell.register(command);
    const inspect = 'printf "RAW=%s SLOT=%s KEEP=%s\\n" "${RAW-unset}" "${SLOT-unset}" "${KEEP-unset}"';
    const parent = `RAW=${entry.env.RAW ?? "unset"} SLOT=${entry.env.SLOT ?? "unset"} KEEP=${entry.env.KEEP ?? "unset"}\n`;
    try {
      for (const source of ["whole", "reused-byte", "file"]) {
        const stdin = source === "reused-byte" ? (async function* () {
          const buffer = new Uint8Array(1);
          for (const byte of [120, 10]) {
            yield new Uint8Array();
            buffer[0] = byte;
            yield buffer;
          }
        })() : "x\n";
        const result = await shell.exec(
          `xargs ${args.join(" ")} ${source === "file" ? "-a /work/input" : ""} sh -c '${inspect}'; ${inspect}`,
          { stdin },
        );
        assert.equal(result.stderr, "", source);
        assert.equal(result.exitCode, 0, source);
        assert.equal(result.stdout, entry.stdout + parent, source);
      }
    } finally { await shell.dispose(); }
  });
}
