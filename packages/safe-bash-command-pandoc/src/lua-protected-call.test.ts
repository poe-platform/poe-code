import {expect,it} from "vitest";
import {createMemoryFuseFileSystem,readFuseDirectory,writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";

// The level-zero case is the recorded original Pandoc 3.15 output.
it.each([
  [0,"false:audit\n"],
  [1,'false:[string "filter.lua"]:1: audit\n'],
])("preserves protected error messages at level %s through the command",async(level,expected)=>{
  const source=`local function audit() local ok,msg=pcall(function()error('audit',${level})end); return tostring(ok)..':'..msg end\nfunction Str(el) return pandoc.Str(tostring(audit())) end`;
  const encoder=new TextEncoder(),fs=createMemoryFuseFileSystem();
  await writeFuseFile(fs,"/filter.lua",encoder.encode(source));
  let stdout="",stderr="";
  const result=await createPandocCommand().execute({
    command:"pandoc",cwd:"/",env:{},fs,
    args:["-f","markdown","-t","plain","--lua-filter","filter.lua"],
    stdin:(async function*(){yield encoder.encode("input\n");})(),signal:new AbortController().signal,
    stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
    stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}
  });
  expect({code:result.exitCode,stdout,stderr}).toEqual({code:0,stdout:expected,stderr:""});
  expect((await readFuseDirectory(fs,"/")).map(entry=>new TextDecoder().decode(entry.name))).toEqual(["filter.lua"]);
});
