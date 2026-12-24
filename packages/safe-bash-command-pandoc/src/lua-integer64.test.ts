import {expect,it} from "vitest";
import {createMemoryFuseFileSystem,writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";

// The first three outputs were recorded from Pandoc 3.15 (Lua 5.4).
// The remaining cases exercise signed 64-bit Lua integer boundaries.
it.each([
  [
    "math.maxinteger",
    "9223372036854775807"
  ],
  [
    "2147483647 + 1",
    "2147483648"
  ],
  [
    "1 << 40",
    "1099511627776"
  ],
  [
    "math.mininteger",
    "-9223372036854775808"
  ],
  [
    "9223372036854775807 + 1",
    "-9223372036854775808"
  ],
  [
    "9007199254740993 + 2",
    "9007199254740995"
  ],
  [
    "0x7fffffffffffffff * 3",
    "9223372036854775805"
  ],
  [
    "(-1) >> 1",
    "9223372036854775807"
  ],
  [
    "1 << 63",
    "-9223372036854775808"
  ],
  [
    "1 << 64",
    "0"
  ],
  [
    "1 >> -40",
    "1099511627776"
  ],
  [
    "math.mininteger // -1",
    "-9223372036854775808"
  ],
  [
    "math.mininteger % -1",
    "0"
  ],
  [
    "9007199254740993 // 3",
    "3002399751580331"
  ],
  [
    "9007199254740993 % 2",
    "1"
  ],
  [
    "~0",
    "-1"
  ],
  [
    "9007199254740993 > 9007199254740992",
    "true"
  ],
  [
    "9007199254740993 == 9007199254740992.0",
    "false"
  ]
])("preserves exact Lua integers in command filters: %s",async(expression,expected)=>{
  const fs=createMemoryFuseFileSystem(),encoder=new TextEncoder();
  await writeFuseFile(fs,"/filter.lua",encoder.encode(`local function audit() return tostring(${expression}) end
function Str(el) return pandoc.Str(audit()) end`));
  let stdout="",stderr="";
  const result=await createPandocCommand().execute({command:"pandoc",args:["-f","markdown","-t","plain","--lua-filter","/filter.lua"],cwd:"/",env:{},fs,signal:new AbortController().signal,
    stdin:(async function*(){yield encoder.encode("input\n");})(),
    stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  expect({result,stdout,stderr}).toEqual({result:{exitCode:0},stdout:expected+"\n",stderr:""});
});
