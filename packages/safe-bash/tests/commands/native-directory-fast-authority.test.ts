import {CommandRegistry} from "safe-bash-contracts";
import assert from "node:assert/strict";
import test from "node:test";
import {MemoryFileSystem} from "../../src/fs/memory/index.js";
import {Shell} from "../../src/shell/shell.js";
import {standardCommands} from "../../src/commands/index.js";
import {FsError} from "safe-bash-contracts";
for(const command of ["echo /dir/*","ls -1 /dir","find /dir",'for x in /dir/*; do echo "$x"; done',"for i in 1 2; do ls -1 /dir; done","find /dir -name '*' | wc -l"]) test(`unlimited Shell ${command} obeys native directory denial`,async()=>{
 const fs=new MemoryFileSystem();await fs.mkdir("/dir");await fs.writeFile("/dir/secret",new Uint8Array());
 const core=fs.fuse!;let denied=0;
 Object.defineProperty(fs,"fuse",{value:{...core,async readdir(){denied++;throw new FsError("EACCES");}}});
 const commands=new CommandRegistry();await standardCommands().setup!({commands,use(){},registerFileSystem(){}});
 const shell=new Shell({fs: fs.fuse!,commands,deviceView:"provided",limits:{maxPathnameComponents:Infinity,maxFileSystemOperations:Infinity}});
 try{await shell.exec("echo warm");await shell.exec("echo warm");const result=await shell.exec(command);assert.ok(denied>0,"native directory reader was bypassed");assert.ok(!result.stdout.includes("secret"),result.stdout);}
 finally{await shell.dispose();}
});
