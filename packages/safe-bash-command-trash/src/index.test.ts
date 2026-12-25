import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createCommandArguments, toByteSource, type CommandContext} from "safe-bash-contracts";
import {createTrashCommand, createTrashCommands, trashCommands, type TrashBackend} from "./index.js";

test("trash commands route through the atomic backend and report failures", async () => {
  const calls: string[]=[];
  const backend: TrashBackend={
    async put(path) { calls.push(path); if(path==="/denied") throw new Error("EACCES: denied"); },
    async list() { return [{item:"id",path:"/a",deletionDate:"2026-11-25T10:00:00"}]; },
    async restore(item) { calls.push(item); },
  };
  const run=async (name:string,args:string[])=>{
    let stdout="",stderr="";
    const values=createCommandArguments(args);
    const result=await createTrashCommand({backend},name).execute({
      command:name,args:values.args,argumentValues:values,cwd:"/work",env:{},
      fs:{} as CommandContext["fs"],stdin:toByteSource(""),signal:new AbortController().signal,
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  };
  assert.equal((await run("trash-put",["a","/b"])).exitCode,0);
  assert.deepEqual(calls,["/work/a","/b"]);
  assert.equal((await run("trash-put",["/denied"])).exitCode,74);
  assert.equal((await run("trash-restore",["../id"])).exitCode,0);
  assert.equal((await run("trash-restore",["id"])).exitCode,0);
  assert.deepEqual(await run("trash-list",[]), {exitCode:0,stdout:"2026-11-25 10:00:00 /a\n",stderr:""});
  assert.deepEqual(createTrashCommands({backend}).map(command => command.name), ["trash", "trash-put", "trash-list", "trash-restore"]);
  const registered:string[]=[];
  assert.throws(()=>trashCommands({backend}).setup({commands:{has:(name:string)=>name==="trash-list",register:(command:{name:string})=>registered.push(command.name)}} as never));
  assert.deepEqual(registered,[]);
});

test("default trash backend uses retained directory authority and releases lookups", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/a", Uint8Array.of(1));
  const core = backing, directory = await core.lookup(core.root, new TextEncoder().encode("work"));
  const calls: string[] = [];
  let lookups = 0, forgotten = 0;
  const lookup = core.lookup.bind(core), forget = core.forget.bind(core);
  const fs = { ...core,
    async lookup(...args: Parameters<typeof lookup>) { lookups++; return lookup(...args); },
    async forget(...args: Parameters<typeof forget>) { forgotten += args[1]; return forget(...args); },
    async trashPut(parent: typeof directory.ino, name: Uint8Array) {
      assert.equal(parent, directory.ino); calls.push(new TextDecoder().decode(name));
    },
    async trashList(parent: typeof directory.ino) {
      assert.equal(parent, directory.ino); return [{ item: "id", path: "/work/a", deletionDate: "2026-11-25T10:00:00" }];
    },
    async trashRestore(parent: typeof directory.ino, item: string) { assert.equal(parent, directory.ino); calls.push(item); },
  };
  let output = "";
  for (const [command, args] of [["trash-put", ["a"]], ["trash-list", []], ["trash-restore", ["id"]]] as const) {
    const result = await createTrashCommand({}, command).execute({ command, args, cwd: "/work", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 0);
  }
  assert.deepEqual(calls, ["a", "id"]);
  assert.equal(output, "2026-11-25 10:00:00 /work/a\n");
  assert.equal(forgotten, lookups);
  assert.deepEqual(await readFuseFile(backing, "/work/a"), Uint8Array.of(1));
  await core.forget(directory.ino, 1);
});

for (const command of ["trash-put", "trash-list", "trash-restore"] as const) {
  for (const primaryFails of [true, false]) test(`${command} preserves primary failure and surfaces standalone cleanup failure: ${primaryFails}`, async () => {
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/work");
    const core = backing;
    let forgotten = 0;
    const operation = async () => { if (primaryFails) throw new Error("primary trash failure"); };
    const fs = { ...core,
      async forget(...args: Parameters<typeof core.forget>) {
        forgotten += args[1];
        await core.forget(...args);
        throw new Error("cleanup failure");
      },
      trashPut: operation,
      async trashList() { await operation(); return []; },
      trashRestore: operation,
    };
    let stderr = "";
    const result = await createTrashCommand({}, command).execute({ command,
      args: command === "trash-list" ? [] : ["item"], cwd: "/work", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, command === "trash-put" ? 74 : 1);
    assert.equal(stderr, `${command}: ${primaryFails ? "primary trash failure" : "cleanup failure"}\n`);
    assert.equal(forgotten, 1);
    await core.destroy();
  });
}

// trash-cli documents trash as an alias for trash-put.
test("trash plugin registers the alias and detects alias conflicts before registration", () => {
  const registered: string[] = [];
  trashCommands().setup({ commands: {
    has: () => false,
    register: (command: { name: string }) => registered.push(command.name),
  } } as never);
  assert.deepEqual(registered, ["trash", "trash-put", "trash-list", "trash-restore"]);
  registered.length = 0;
  assert.throws(() => trashCommands().setup({ commands: {
    has: (name: string) => name === "trash",
    register: (command: { name: string }) => registered.push(command.name),
  } } as never), /Command already registered: trash/);
  assert.deepEqual(registered, []);
});
