import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

for (const declaration of ["-a target=(one two)", "-A target=([key]=one)"]) {
  test(`prefixed eval restores its scalar after local ${declaration}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`
      target=batch.state
      build() { local ${declaration}; }
      echo old >batch.state
      echo pending >staging.state
      target=staging.state eval 'build; echo "inside:$target"'
      echo "outside:$target"
      echo updated >"$target"
    `, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      "inside:staging.state\noutside:batch.state\n", "", 0,
    ]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables.target, "batch.state");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/batch.state")), "updated\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/staging.state")), "pending\n");
  });
}

// Recorded Bash behavior: local array writes cannot replace an older eval prefix.
for (const [name, source, stdout] of [
  [
    "nested eval and caller local",
    `target=global; build(){ local -a target=(one two); };
     outer(){ local target=caller;
       target=middle eval 'target=inner eval build; echo "middle:$target"';
       echo "caller:$target";
     }; outer; echo "global:$target"`,
    "middle:middle\ncaller:caller\nglobal:global\n",
  ],
  [
    "write through a dynamically scoped local",
    `target=global; write(){ target=(one two); };
     build(){ local target=local; write; };
     target=temp eval 'build; echo "eval:$target"'; echo "global:$target"`,
    "eval:temp\nglobal:global\n",
  ],
] as const) {
  test(`prefixed eval restores ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(source);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
  });
}
