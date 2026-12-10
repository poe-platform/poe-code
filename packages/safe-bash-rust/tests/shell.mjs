import { mkdirFusePath, readFuseFile, statFusePath, toByteSource, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "@poe-code/safe-bash-rust";

async function test() {
  const [shell, other] = await Promise.all([
    createRustWasmBash({ cwd: "/", files: { "/items": "z\na\na\n" }, symlinks: { "/alias": "/items" } }),
    createRustWasmBash({ cwd: "/", files: { "/pinned": Uint8Array.of(255, 7) } }),
  ]);
  try {
    if (shell.instance.exports.memory === other.instance.exports.memory) throw new Error("shared shell memory");
    const previous = other.fs;
    const name = value => new TextEncoder().encode(value);
    await previous.checkLink(previous.root, name("future-source"), previous.root, name("future-target"));
    const entry = await previous.lookup(previous.root, new TextEncoder().encode("pinned"));
    const fh = await previous.open(entry.ino, { access: "read" });
    other.mountDevices();
    const mounted = await statFusePath(other.fs, "/pinned");
    if (mounted.identityDomain !== entry.attr.identityDomain) throw new Error("remount changed the file identity domain");
    const pinned = await previous.read(entry.ino, fh, 0n, 2);
    if (pinned[0] !== 255 || pinned[1] !== 7) throw new Error("remount lost a retained file handle");
    await other.fs.destroy();
    await other.dispose();
    const stat = await statFusePath(shell.fs, "/items"), alias = await statFusePath(shell.fs, "/alias");
    if (!stat.identityDomain || stat.identityDomain !== alias.identityDomain || stat.ino !== alias.ino)
      throw new Error("alias lost the file identity");
    shell.register({ name: "records", async execute(ctx) {
      const pluginStat = await statFusePath(ctx.fs, "/alias");
      if (pluginStat.identityDomain !== stat.identityDomain) throw new Error("command fork changed the file identity domain");
      await ctx.stdout.write(await readFuseFile(ctx.fs, "/alias"));
      return { exitCode: 0 };
    } });
    const input = (async function* () { yield new TextEncoder().encode("b\n"); })();
    const result = await shell.exec("{ records; cat; } | LC_ALL=C sort | uniq", { stdin: input });
    if (result.exitCode || result.stderr || result.stdout !== "a\nb\nz\n") throw new Error(JSON.stringify(result));
    await writeFuseFile(shell.fs, "/upper.lua", toByteSource("function Str(el) return pandoc.Str(el.text:gsub('%l', string.upper)) end"));
    const filtered = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/upper.lua");
    if (filtered.exitCode || filtered.stderr || filtered.stdout !== "HELLO\n") throw new Error(JSON.stringify(filtered));
    await writeFuseFile(shell.fs, "/bytes.lua", toByteSource(Uint8Array.from([
      ...new TextEncoder().encode("function Str(el) return pandoc.Str(tostring(string.byte('"),
      255,
      ...new TextEncoder().encode("'))) end"),
    ])));
    const binary = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/bytes.lua");
    if (binary.exitCode || binary.stderr || binary.stdout !== "255\n") throw new Error(JSON.stringify(binary));
    await writeFuseFile(shell.fs, "/numbers.lua", toByteSource("function Str(el) local n=2147483647; return pandoc.Str(table.concat({n+1,math.type(1.0),0x1.8p2,1e21,10000000000000.5},',')) end"));
    const numeric = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/numbers.lua");
    if (numeric.exitCode || numeric.stderr || numeric.stdout !== "-2147483648,float,6.0,1e+21,10000000000001.0\n") throw new Error(JSON.stringify(numeric));
    await writeFuseFile(shell.fs, "/format.lua", toByteSource("function Str(el) return pandoc.Str(string.format('%s:%04d:%.0f:%a','item',7,2.5,1.25)) end"));
    const formatted = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/format.lua");
    if (formatted.exitCode || formatted.stderr || formatted.stdout !== "item:0007:3:0x1.4p+0\n") throw new Error(JSON.stringify(formatted));
    await writeFuseFile(shell.fs, "/metatable.lua", toByteSource("function Str(el) getmetatable('').__tostring=function(s) return '['..s..']' end; local t=setmetatable({}, {__unm=function(a,b) return rawequal(a,b) and 7 end}); return pandoc.Str(string.format('%s:%d:%q','item',-t,'item')) end"));
    const metatable = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/metatable.lua");
    if (metatable.exitCode || metatable.stderr || metatable.stdout !== '[item]:7:"item"\n') throw new Error(JSON.stringify(metatable));
    await writeFuseFile(shell.fs, "/radix.lua", toByteSource("function Str(el) return pandoc.Str(table.concat({tonumber('12z',10),tonumber('9007199254740995',10),tonumber('+000ffg',16)},',')) end"));
    const radix = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/radix.lua");
    if (radix.exitCode || radix.stderr || radix.stdout !== "12,4,255\n") throw new Error(JSON.stringify(radix));
    await writeFuseFile(shell.fs, "/intern.lua", toByteSource("function Str(el) local prefix='\\6\\246\\1'; oa=8; return pandoc.Str(tostring(_G[string.char(6,246,1)])) end"));
    const interned = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/intern.lua");
    if (interned.exitCode || interned.stderr || interned.stdout !== "8\n") throw new Error(JSON.stringify(interned));
    await writeFuseFile(shell.fs, "/pack.lua", toByteSource("function Str(el) local s=string.pack('>i2I2fd',-123,50000,1.25,-2.5); return pandoc.Str(table.concat({string.unpack('>i2I2fd',s)},',')) end"));
    const luaPacked = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/pack.lua");
    if (luaPacked.exitCode || luaPacked.stderr || luaPacked.stdout !== "-123,50000,1.25,-2.5,17\n") throw new Error(JSON.stringify(luaPacked));
    await writeFuseFile(shell.fs, "/random.lua", toByteSource("function Str(el) math.randomseed(17); return pandoc.Str(table.concat({math.random(),math.random(10),math.random(-10,10),tostring(math.ult(0,-1))},',')) end"));
    const random = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/random.lua");
    if (random.exitCode || random.stderr || random.stdout !== "0.50513732433319,3,-10,true\n") throw new Error(JSON.stringify(random));
    await writeFuseFile(shell.fs, "/environment.lua", toByteSource("function Str(el) local function read(_ENV) return answer end; local env=setmetatable({}, {__index=function(t,k) return k=='answer' and 42 end}); return pandoc.Str(tostring(read(env))) end"));
    const environment = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/environment.lua");
    if (environment.exitCode || environment.stderr || environment.stdout !== "42\n") throw new Error(JSON.stringify(environment));
    await writeFuseFile(shell.fs, "/jumps.lua", toByteSource("function Str(el) local seen={}; local i=0; ::again:: i=i+1; local x=(x or 0)+1; seen[i]=x; if i<2 then goto again end; return pandoc.Str(table.concat(seen,',')) end"));
    const jumps = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/jumps.lua");
    if (jumps.exitCode || jumps.stderr || jumps.stdout !== "1,1\n") throw new Error(JSON.stringify(jumps));
    await writeFuseFile(shell.fs, "/string-positions.lua", toByteSource("function Str(el) return pandoc.Str(table.concat({select('#',string.byte('abc',0)),string.byte('abc',nil),string.sub('abc',2,nil),string.rep('ab',2,nil)},':')) end"));
    const positions = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/string-positions.lua");
    if (positions.exitCode || positions.stderr || positions.stdout !== "0:97:bc:abab\n") throw new Error(JSON.stringify(positions));
    await writeFuseFile(shell.fs, "/tables.lua", toByteSource("function Str(el) local values={3,1,2}; local t=setmetatable({}, {__len=function() return 3 end,__index=function(_,i) return values[i] end,__newindex=function(_,i,v) values[i]=v end}); table.sort(t); table.insert(t,2,7); local x={1,2,3}; table.move(x,1,2,2,nil); return pandoc.Str(table.concat({table.unpack(values,nil,nil)},',')..':'..table.concat(x,',')) end"));
    const tables = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/tables.lua");
    if (tables.exitCode || tables.stderr || tables.stdout !== "1,7,2,3:1,1,2\n") throw new Error(JSON.stringify(tables));
    await writeFuseFile(shell.fs, "/lengths.lua", toByteSource("function Str(el) local t={1,2,nil,4}; local n=rawlen(t); table.insert(t,5); local wide={}; for i=0,32 do wide[2.0^i]=true end; return pandoc.Str(n..':'..#t..':'..t[5]..':'..rawlen(wide)) end"));
    const lengths = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/lengths.lua");
    if (lengths.exitCode || lengths.stderr || lengths.stdout !== "4:5:5:0\n") throw new Error(JSON.stringify(lengths));
    await writeFuseFile(shell.fs, "/iteration.lua", toByteSource("function Str(el) local t={a=1,b=2,c=3}; local sum=0; for k,v in pairs(t) do t[k]=nil; sum=sum+v end; local done=next(t); t.a=4; local key,value=next(t); local array={10,[1]=20}; return pandoc.Str(sum..':'..tostring(done)..':'..key..':'..value..':'..array[1]) end"));
    const iteration = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/iteration.lua");
    if (iteration.exitCode || iteration.stderr || iteration.stdout !== "6:nil:a:4:10\n") throw new Error(JSON.stringify(iteration));
    await writeFuseFile(shell.fs, "/base.lua", toByteSource("function Str(el) local t={a='KEEP'}; rawset(t,'a',nil); return pandoc.Str(type(nil)..':'..select('#more',1,nil,3)..':'..tostring(rawget(t,'a'))) end"));
    const base = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/base.lua");
    if (base.exitCode || base.stderr || base.stdout !== "nil:3:nil\n") throw new Error(JSON.stringify(base));
    await writeFuseFile(shell.fs, "/base.lua", toByteSource("function Str(el) local t={a='KEEP'}; rawset(t,'a'); return el end"));
    await writeFuseFile(shell.fs, "/base.saved", toByteSource("KEEP"));
    const missingBaseValue = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/base.lua -o /base.saved");
    if (missingBaseValue.exitCode !== 4 || missingBaseValue.stdout || missingBaseValue.stderr !== "E_AST: Value expected\n" || new TextDecoder().decode(await readFuseFile(shell.fs, "/base.saved")) !== "KEEP") throw new Error(JSON.stringify(missingBaseValue));
    for (const [source, expected] of [
      ["function Str(el) error(false);return el end", "Lua filter execution failed"],
      ["function Str(el) error(42);return el end", "42"],
      ["function Str(el) return pandoc.Str(tostring(math.type())) end", "Value expected"],
      ["function Str(el) return pandoc.Str(tostring(math.sqrt(nil))) end", "Expected Lua number"],
      ["function Str(el) return pandoc.Str(tostring(math.fmod(1,0))) end", "Zero divisor"],
      ["function Str(el) return pandoc.Str(string.upper(nil)) end", "Expected Lua string or number for concatenation"],
      ["function Str(el) return pandoc.Str(string.char(65.5)) end", "Number has no integer representation"],
      ["function Str(el) return pandoc.Str(string.char(-1)) end", "Value out of range"],
      ["function Str(el) return pandoc.Str(tostring(string.find('abc','a',4294967297))) end", "Number has no integer representation"],
      ["function Str(el) return pandoc.Str(string.gsub('a','a','b',1.5)) end", "Number has no integer representation"],
      ["function Str(el)\n local function fail()\n  error('broken',2)\n end\n fail()\n return el\nend", '[string "/errors.lua"]:5: broken'],
      ["function Str(el) local function fail() return error('broken',2) end;fail();return el end", "pandoc constructors:159: broken"],
      ["function Str(el) table.sort({2,1},function() error('broken',2) end);return el end", "table:104: broken"],
      ["function Str(el) table.sort({2,1},function() error('broken',3) end);return el end", "table:136: broken"],
    ]) {
      await writeFuseFile(shell.fs, "/errors.lua", toByteSource(source));
      const error = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/errors.lua -o /base.saved");
      if (error.exitCode !== 4 || error.stdout || error.stderr !== `E_AST: ${expected}\n` || new TextDecoder().decode(await readFuseFile(shell.fs, "/base.saved")) !== "KEEP") throw new Error(JSON.stringify(error));
    }
    await mkdirFusePath(shell.fs, "/filters", {recursive: true});
    for (const [label, expected] of [
      ["@source", "source"],
      ["a".repeat(45), `[string "${"a".repeat(45)}..."]`],
      [`@${"x".repeat(60)}`, `...${"x".repeat(57)}`],
      [`=${"x".repeat(61)}`, "x".repeat(60)],
    ]) {
      await writeFuseFile(shell.fs, `/filters/${label}`, toByteSource("function Str(el) error('broken');return el end"));
      const error = await shell.exec(`(cd /filters && printf hello | pandoc -f markdown -t plain -L '${label}' -o /base.saved)`);
      if (error.exitCode !== 4 || error.stdout || error.stderr !== `E_AST: ${expected}:1: broken\n` || new TextDecoder().decode(await readFuseFile(shell.fs, "/base.saved")) !== "KEEP") throw new Error(JSON.stringify(error));
    }
    await writeFuseFile(shell.fs, "/filters/upper.lua", toByteSource("function Str(el) return pandoc.Str(el.text:upper()) end"));
    const relativeFilter = await shell.exec("(cd /filters && printf hello | pandoc -f markdown -t plain -L ./upper.lua)");
    if (relativeFilter.exitCode || relativeFilter.stderr || relativeFilter.stdout !== "HELLO\n") throw new Error(JSON.stringify(relativeFilter));
    for (const path of ["missing/../filters/upper.lua", "filters/upper.lua/", "filters/upper.lua/../upper.lua"]) {
      const error = await shell.exec(`printf hello | pandoc -f markdown -t plain -L '${path}' -o /base.saved`);
      if (error.exitCode !== 9 || error.stdout || error.stderr !== "E_IO: Capability failed\n" || new TextDecoder().decode(await readFuseFile(shell.fs, "/base.saved")) !== "KEEP") throw new Error(JSON.stringify(error));
    }
    await writeFuseFile(shell.fs, "/utf8.lua", toByteSource("function Str(el) local f,s=utf8.codes('abc');local k,v=f(s,2147483648);return pandoc.Str(k..':'..v..':'..utf8.len(123)) end"));
    const utf8 = await shell.exec("printf a | pandoc -f markdown -t plain -L /utf8.lua");
    if (utf8.exitCode || utf8.stderr || utf8.stdout !== "1:97:3\n") throw new Error(JSON.stringify(utf8));
    await writeFuseFile(shell.fs, "/utf8.lua", toByteSource("function Str(el) return pandoc.Str(utf8.char(2147483648)) end"));
    const utf8Error = await shell.exec("printf a | pandoc -f markdown -t plain -L /utf8.lua -o /base.saved");
    if (utf8Error.exitCode !== 4 || utf8Error.stdout || utf8Error.stderr !== "E_AST: Number has no integer representation\n" || new TextDecoder().decode(await readFuseFile(shell.fs, "/base.saved")) !== "KEEP") throw new Error(JSON.stringify(utf8Error));
    await writeFuseFile(shell.fs, "/lexer.lua", toByteSource("--comment\rfunction Str(el) local s='\\u{41}'..[[\r\nx\r\ny]]..'a\\z\u000bb';return pandoc.Str((s:gsub('.',function(c)return string.format('%02x',string.byte(c)) end))) end"));
    const lexed = await shell.exec("printf a | pandoc -f markdown -t plain -L /lexer.lua");
    if (lexed.exitCode || lexed.stderr || lexed.stdout !== "41780a796162\n") throw new Error(JSON.stringify(lexed));
    await writeFuseFile(shell.fs, "/dump.lua", toByteSource("function Str(el) local x=7;local f=function(y)return x+y end;local b=string.dump(f,true);return pandoc.Str(type(b)..':'..string.byte(b,1)..':'..#b..':'..tostring(#b<#string.dump(f))) end"));
    const dumped = await shell.exec("printf hello | pandoc -f markdown -t plain -L /dump.lua");
    if (dumped.exitCode || dumped.stderr || dumped.stdout !== "string:27:88:true\n") throw new Error(JSON.stringify(dumped));
    await writeFuseFile(shell.fs, "/strings.lua", toByteSource("function Str(el) return pandoc.Str(string.char('65','66')..':'..tostring(string.find('abc','a',nil))..':'..string.reverse(123)) end"));
    const strings = await shell.exec("printf hello | pandoc -f markdown -t plain -L /strings.lua");
    if (strings.exitCode || strings.stderr || strings.stdout !== "AB:1:321\n") throw new Error(JSON.stringify(strings));
    await writeFuseFile(shell.fs, "/math-defaults.lua", toByteSource("function Str(el) return pandoc.Str(tostring(math.log(1,nil))..':'..tostring(math.atan(0,nil))..':'..tostring(math.type(nil))..':'..math.type(math.abs('1'))) end"));
    const mathDefaults = await shell.exec("printf hello | pandoc -f markdown -t plain -L /math-defaults.lua");
    if (mathDefaults.exitCode || mathDefaults.stderr || mathDefaults.stdout !== "0.0:0.0:nil:float\n") throw new Error(JSON.stringify(mathDefaults));
    await writeFuseFile(shell.fs, "/remove.lua", toByteSource("function Str(el) local t={1,2}; local a=table.remove(t,3); local b=table.remove(t,nil); local p=setmetatable({[3]=7},{__len=function() return 3 end}); return pandoc.Str(tostring(a)..':'..b..':'..t[1]..':'..table.remove(p)) end"));
    const removed = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/remove.lua");
    if (removed.exitCode || removed.stderr || removed.stdout !== "nil:2:1:7\n") throw new Error(JSON.stringify(removed));
    await writeFuseFile(shell.fs, "/varargs.lua", toByteSource("function Str(el) if false then return ... end; return el end"));
    const varargs = await shell.exec("printf hello | pandoc -f markdown -t plain -L=/varargs.lua");
    if (varargs.exitCode !== 4 || varargs.stdout || varargs.stderr !== "E_AST: cannot use '...' outside a vararg function\n") throw new Error(JSON.stringify(varargs));
    await writeFuseFile(shell.fs, "/attachments.pdf", toByteSource(Uint8Array.from(atob("JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgL05hbWVzIDw8IC9FbWJlZGRlZEZpbGVzIDYgMCBSID4+ICA+PgplbmRvYmoKMiAwIG9iago8PCAvVHlwZSAvUGFnZXMgL0NvdW50IDEgL0tpZHMgWzMgMCBSXSA+PgplbmRvYmoKMyAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDEwIDEwXSAvUmVzb3VyY2VzIDw8Pj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAzID4+CnN0cmVhbQpBQkMKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9GaWxlc3BlYyAvRiAoYWN0dWFsLmJpbikgL0VGIDw8IC9VRiAzIDAgUiAvRiA0IDAgUiA+PiA+PgplbmRvYmoKNiAwIG9iago8PCAvTmFtZXMgWyhhbHBoYSkgNSAwIFIgKGJldGEpIDcgMCBSXSA+PgplbmRvYmoKNyAwIG9iago8PCAvVHlwZSAvRmlsZXNwZWMgL0YgKG90aGVyLmJpbikgL0VGIDw8IC9GIDggMCBSID4+ID4+CmVuZG9iago4IDAgb2JqCjw8IC9MZW5ndGggMyA+PgpzdHJlYW0KWFlaCmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDkKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwOTMgMDAwMDAgbiAKMDAwMDAwMDE1MCAwMDAwMCBuIAowMDAwMDAwMjM1IDAwMDAwIG4gCjAwMDAwMDAyODcgMDAwMDAgbiAKMDAwMDAwMDM2OSAwMDAwMCBuIAowMDAwMDAwNDI2IDAwMDAwIG4gCjAwMDAwMDA0OTcgMDAwMDAgbiAKdHJhaWxlciA8PCAvU2l6ZSA5IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo1NDkKJSVFT0YK"), char => char.charCodeAt(0))));
    await writeFuseFile(shell.fs, "/metadata.pdf", toByteSource(Uint8Array.from(atob("JVBERi0xLjcKJcKBwoHCgcKBCgoxIDAgb2JqCjw8Ci9UeXBlIC9DYXRhbG9nCi9QYWdlcyAyIDAgUgovTWV0YWRhdGEgNiAwIFIKPj4KZW5kb2JqCgoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDUgMCBSIF0KPj4KZW5kb2JqCgozIDAgb2JqCjw8Ci9Qcm9kdWNlciAoQHBvZS1jb2RlL3BkZi1hc3QpCj4+CmVuZG9iagoKNCAwIG9iago8PAovRmlsdGVyIC9GbGF0ZURlY29kZQovTGVuZ3RoIDgKPj4Kc3RyZWFtCnicAwAAAAABCmVuZHN0cmVhbQplbmRvYmoKCjUgMCBvYmoKPDwKL1R5cGUgL1BhZ2UKL1BhcmVudCAyIDAgUgovTWVkaWFCb3ggWyAwIDAgMTAwIDIwMCBdCi9SZXNvdXJjZXMgPDwKL0ZvbnQgPDwKPj4KPj4KL0NvbnRlbnRzIDQgMCBSCj4+CmVuZG9iagoKNiAwIG9iago8PAovVHlwZSAvTWV0YWRhdGEKL1N1YnR5cGUgL1hNTAovTGVuZ3RoIDMxCj4+CnN0cmVhbQrvu788cm9vdD5aYcW8w7PFgsSHIPCfmIA8L3Jvb3Q+CmVuZHN0cmVhbQplbmRvYmoKCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAyMCAwMDAwMCBuIAowMDAwMDAwMDg2IDAwMDAwIG4gCjAwMDAwMDAxNDYgMDAwMDAgbiAKMDAwMDAwMDE5OCAwMDAwMCBuIAowMDAwMDAwMjc3IDAwMDAwIG4gCjAwMDAwMDAzOTYgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA3Ci9Sb290IDEgMCBSCi9JbmZvIDMgMCBSCj4+CgpzdGFydHhyZWYKNTA4CiUlRU9G"), char => char.charCodeAt(0))));
    const xmlInfo = await shell.exec("pdfinfo -meta -url /metadata.pdf");
    if (xmlInfo.exitCode || xmlInfo.stderr || xmlInfo.stdout !== "<root>Zażółć 😀</root>\n") throw new Error(JSON.stringify(xmlInfo));
    const metadataInfo = await shell.exec("pdfinfo /metadata.pdf");
    if (metadataInfo.exitCode || metadataInfo.stderr || !metadataInfo.stdout.includes("Metadata Stream: yes\n")) throw new Error(JSON.stringify(metadataInfo));
    await writeFuseFile(shell.fs, "/custom.pdf", toByteSource(Uint8Array.from(atob("JVBERi0xLjcKJcKBwoHCgcKBCgoxIDAgb2JqCjw8Ci9UeXBlIC9DYXRhbG9nCi9QYWdlcyAyIDAgUgo+PgplbmRvYmoKCjIgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9Db3VudCAxCi9LaWRzIFsgNSAwIFIgXQo+PgplbmRvYmoKCjMgMCBvYmoKPDwKL3plYnJhIChsYXN0KQovVGl0bGUgKFByaW50KQovQWxwaGEgKGZpcnN0KQovWm9vIChiZWZvcmUgbG93ZXJjYXNlKQovTnVtYmVyIDQyCi9OYW1lIC9WYWx1ZQo+PgplbmRvYmoKCjQgMCBvYmoKPDwKL0ZpbHRlciAvRmxhdGVEZWNvZGUKL0xlbmd0aCA4Cj4+CnN0cmVhbQp4nAMAAAAAAQplbmRzdHJlYW0KZW5kb2JqCgo1IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9QYXJlbnQgMiAwIFIKL01lZGlhQm94IFsgMCAwIDEwMCAyMDAgXQovUmVzb3VyY2VzIDw8Ci9Gb250IDw8Cj4+Cj4+Ci9Db250ZW50cyA0IDAgUgo+PgplbmRvYmoKCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAyMCAwMDAwMCBuIAowMDAwMDAwMDcwIDAwMDAwIG4gCjAwMDAwMDAxMzAgMDAwMDAgbiAKMDAwMDAwMDI0NCAwMDAwMCBuIAowMDAwMDAwMzIzIDAwMDAwIG4gCnRyYWlsZXIKPDwKL1NpemUgNgovUm9vdCAxIDAgUgovSW5mbyAzIDAgUgo+PgoKc3RhcnR4cmVmCjQ0MgolJUVPRg=="), char => char.charCodeAt(0))));
    const customInfo = await shell.exec("pdfinfo -custom /custom.pdf");
    if (customInfo.exitCode || customInfo.stderr || customInfo.stdout !== "Alpha:           first\nTitle:           Print\nZoo:             before lowercase\nzebra:           last\n") throw new Error(JSON.stringify(customInfo));
    const ordinaryInfo = await shell.exec("pdfinfo /attachments.pdf");
    const rangedInfo = await shell.exec("pdfinfo -f 1tail -l 0 /attachments.pdf");
    if (ordinaryInfo.exitCode || rangedInfo.exitCode || rangedInfo.stderr || rangedInfo.stdout !== ordinaryInfo.stdout) throw new Error(JSON.stringify(rangedInfo));
    const negativeInfo = await shell.exec("pdfinfo -l -1 /attachments.pdf");
    if (negativeInfo.exitCode || negativeInfo.stderr || !negativeInfo.stdout.includes("Page    1 size:  10 x 10 pts\n")) throw new Error(JSON.stringify(negativeInfo));
    await writeFuseFile(shell.fs, "/recovered.pdf", toByteSource("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n3 0 obj << /Title (Recovered) >> endobj\n"));
    const trailer = await shell.exec("qpdf /recovered.pdf --show-object=trailer");
    if (trailer.exitCode !== 3 || trailer.stdout !== "<<  >>\n" || trailer.stderr !== "WARNING: /recovered.pdf: Damaged cross-reference data; reconstructing cross-reference table\nqpdf: operation succeeded with warnings\n") throw new Error(JSON.stringify(trailer));
    const emptyInfo = await shell.exec("pdfinfo /recovered.pdf");
    if (emptyInfo.exitCode !== 99 || emptyInfo.stdout || emptyInfo.stderr !== "Command Line Error: Wrong page range given: the first page (1) can not be after the last page (1).\n") throw new Error(JSON.stringify(emptyInfo));
    await writeFuseFile(shell.fs, "/range.saved", toByteSource("KEEP"));
    const rangeError = await shell.exec("qpdf /recovered.pdf --pages . 1 -- /range.saved");
    if (rangeError.exitCode !== 2 || rangeError.stdout || rangeError.stderr !== "qpdf: parsing numeric range for /recovered.pdf: error at * in numeric range *1: number 1 out of range\n" || new TextDecoder().decode(await readFuseFile(shell.fs, "/range.saved")) !== "KEEP") throw new Error(JSON.stringify(rangeError));
    await writeFuseFile(shell.fs, "/bad-root.pdf", toByteSource("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\ntrailer << /Root 9 0 R >>\n"));
    const rootError = await shell.exec("qpdf /bad-root.pdf /range.saved");
    if (rootError.exitCode !== 2 || rootError.stdout || rootError.stderr !== "qpdf: /bad-root.pdf: unable to find /Root dictionary\n" || new TextDecoder().decode(await readFuseFile(shell.fs, "/range.saved")) !== "KEEP") throw new Error(JSON.stringify(rootError));
    const attachments = await shell.exec("qpdf /attachments.pdf --list-attachments");
    if (attachments.exitCode || attachments.stderr || attachments.stdout !== "beta -> 8,0\n") throw new Error(JSON.stringify(attachments));
    const missingAttachment = await shell.exec("qpdf /attachments.pdf --show-attachment=alpha");
    if (missingAttachment.exitCode !== 2 || missingAttachment.stdout || missingAttachment.stderr !== "qpdf: attachment alpha not found\n") throw new Error(JSON.stringify(missingAttachment));
    const generated = await shell.exec("ffmpeg -f lavfi -i color=c=orange:s=80x60:r=10:d=0.2 -an /clip.mp4");
    if (generated.exitCode || generated.stderr) throw new Error(JSON.stringify(generated));
    const clip = await readFuseFile(shell.fs, "/clip.mp4");
    await writeFuseFile(shell.fs, "/clip.head", toByteSource(clip.subarray(0, 17)));
    await writeFuseFile(shell.fs, "/ clip%02d.tail ", toByteSource(clip.subarray(17)));
    const media = await shell.exec("ffmpeg -i 'concat:clip.head|file:/ clip%02d.tail ' -c copy /copy.mp4 && ffprobe -show_entries stream=width,height,coded_width,coded_height,nb_frames -of csv=p=0 'concat:copy.mp4|clip.mp4'");
    if (media.exitCode || media.stderr || media.stdout !== "80,60,80,60,2\n") throw new Error(JSON.stringify(media));
    const sought = await shell.exec("ffmpeg -ss 0.1 -i /clip.mp4 /sought.mp4 && ffprobe -show_entries stream=nb_frames -of csv=p=0 /sought.mp4");
    if (sought.exitCode || sought.stderr || sought.stdout !== "1\n") throw new Error(JSON.stringify(sought));
    const copiedSeek = await shell.exec("ffmpeg -ss 0.1 -i /clip.mp4 -c copy /copied-seek.mp4 && ffprobe -count_frames -show_entries stream=nb_frames,nb_read_frames -of csv=p=0 /copied-seek.mp4");
    if (copiedSeek.exitCode || copiedSeek.stderr || copiedSeek.stdout !== "2,1\n") throw new Error(JSON.stringify(copiedSeek));
    const rawYuv = await shell.exec("ffmpeg -i /clip.mp4 -map 0:v -vf reverse -fps_mode passthrough -pix_fmt yuv420p -f rawvideo /output.yuv");
    if (rawYuv.exitCode || rawYuv.stderr) throw new Error(JSON.stringify(rawYuv));
    const actualYuv = await readFuseFile(shell.fs, "/output.yuv");
    // Native FFmpeg 7.0.2 decodes these two orange frames as Y=165/U=42/V=179.
    if (actualYuv.length !== 14400 || actualYuv.some((byte, i) => byte !== (i % 7200 < 4800 ? 165 : i % 7200 < 6000 ? 42 : 179))) throw new Error("raw YUV differs from native FFmpeg");
    const looped = await shell.exec("ffmpeg -stream_loop 1 -i /copied-seek.mp4 -vf hflip,vflip -fps_mode passthrough -pix_fmt yuv420p -f rawvideo /looped.yuv");
    if (looped.exitCode || looped.stderr) throw new Error(JSON.stringify(looped));
    const loopedYuv = await readFuseFile(shell.fs, "/looped.yuv");
    if (loopedYuv.length !== actualYuv.length || loopedYuv.some((byte, i) => byte !== actualYuv[i])) throw new Error("looped YUV includes hidden frames or changes planes");
    const cadence = await shell.exec("ffmpeg -i /clip.mp4 -r 20 -pix_fmt yuv420p -f rawvideo /cadence.yuv");
    if (cadence.exitCode || cadence.stderr) throw new Error(JSON.stringify(cadence));
    const cadenceYuv = await readFuseFile(shell.fs, "/cadence.yuv");
    if (cadenceYuv.length !== 28800 || cadenceYuv.some((byte, i) => byte !== actualYuv[i % 7200])) throw new Error("20 FPS output differs from native FFmpeg");
    const mappedCadence = await shell.exec("ffmpeg -i /clip.mp4 -map 0:v -map 0:v -vsync 0 -fps_mode:v:1 cfr -r:v:1 20 /mapped-cadence.mp4 && ffprobe -show_entries stream=nb_frames -of csv=p=0 /mapped-cadence.mp4");
    if (mappedCadence.exitCode || mappedCadence.stderr || mappedCadence.stdout !== "2\n4\n") throw new Error(JSON.stringify(mappedCadence));
    // Three APNG pictures at 0, 0.2 and 0.6 seconds yield four default frames.
    const animationHex = "89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e000000086163544c000000030000000220e3dbec0000001a6663544c00000000000000040000000400000000000000000001000500005c2e44dc0000001249444154789c63fccfc0004408c048ba00003fbd07fde53407d70000001a6663544c000000010000000400000004000000000000000000020005000080fdd4d8000000156664415400000002789c6364f80f844880917401003bc107fdd052fd500000001a6663544c00000003000000040000000400000000000000000001000500002acb7de1000000176664415400000004789c636460f8ff9f010930922e000037c507fd35df25ad0000000049454e44ae426082";
    await writeFuseFile(shell.fs, "/animation.apng", toByteSource(Uint8Array.from({length: animationHex.length / 2}, (_, i) => parseInt(animationHex.slice(i * 2, i * 2 + 2), 16))));
    const animationSource = await shell.exec("ffprobe -show_entries stream=r_frame_rate,avg_frame_rate,time_base -of csv=p=0 /animation.apng");
    if (animationSource.exitCode || animationSource.stderr || animationSource.stdout !== "5/1,5/1,1/100000\n") throw new Error(JSON.stringify(animationSource));
    const animation = await shell.exec("ffmpeg -i /animation.apng /animation.mp4 && ffprobe -show_entries stream=time_base,nb_frames -of csv=p=0 /animation.mp4");
    if (animation.exitCode || animation.stderr || animation.stdout !== "1/10240,4\n") throw new Error(JSON.stringify(animation));
    await writeFuseFile(shell.fs, "/source sheet.csv", toByteSource("Name,Value,Total\nAda,2,=B2+3\n"));
    const office = await shell.exec("soffice --convert-to xlsx --outdir /exports '/source sheet.csv' >/dev/null && libreoffice --convert-to csv --outdir /reopened '/exports/source sheet.xlsx' >/dev/null && cat '/reopened/source sheet.csv'");
    if (office.exitCode || office.stderr || office.stdout !== "Name,Value,Total\nAda,2,5\n") throw new Error(JSON.stringify(office));
    const table = await shell.exec("ssconvert -T Gnumeric_html:latex_table '/source sheet.csv' /table.csv && cat /table.csv");
    if (table.exitCode || table.stderr || !table.stdout.endsWith("Name\t&Value\t&Total\\\\\nAda\t&2\t&5\\\\\n")) throw new Error(JSON.stringify(table));
    const updated = await shell.exec("ssconvert --set 'B2=9' --set 'A2=25%' '/source sheet.csv' /updated.csv && cat /updated.csv");
    if (updated.exitCode || updated.stderr || updated.stdout !== "Name,Value,Total\n0.25,9,12\n") throw new Error(JSON.stringify(updated));
    const dates = await shell.exec("ssconvert --set 'A2==DATE(2024,1,1)' --set 'B2==DATE(2024,1,1)+0.5' '/source sheet.csv' /dates.csv && cat /dates.csv");
    if (dates.exitCode || dates.stderr || dates.stdout !== "Name,Value,Total\n2024/01/01,45292.5,45295.5\n") throw new Error(JSON.stringify(dates));
    await writeFuseFile(shell.fs, "/precision.csv", toByteSource("Value,Result\n1.20,=A2*2\n2.30,=A3*2\n"));
    const precision = await shell.exec("ssconvert -O format=preserve /precision.csv /preserved.csv && cat /preserved.csv");
    if (precision.exitCode || precision.stderr || precision.stdout !== "Value,Result\n1.20,2.4\n2.30,4.6\n") throw new Error(JSON.stringify(precision));
    for (const [encoding, bytes] of [
      ["ISO-8859-1", Uint8Array.of(67, 97, 102, 233, 10)],
      ["UTF-16LE", Uint8Array.of(67, 0, 97, 0, 102, 0, 233, 0, 10, 0)]
    ]) {
      await writeFuseFile(shell.fs, "/encoded.csv", toByteSource(bytes));
      const decoded = await shell.exec(`ssconvert -E ${encoding} /encoded.csv /decoded.csv && cat /decoded.csv`);
      if (decoded.exitCode || decoded.stderr || decoded.stdout !== "Café\n") throw new Error(JSON.stringify(decoded));
    }
    for (const extension of ["xlsx", "ods"]) {
      const imported = await shell.exec(`ssconvert --set 'A2=25%' '/source sheet.csv' /typed.${extension} && ssconvert --set 'B2=9' /typed.${extension} /imported.csv && cat /imported.csv`);
      if (imported.exitCode || imported.stderr || imported.stdout !== "Name,Value,Total\n0.25,9,12\n") throw new Error(JSON.stringify(imported));
      const renamed = await shell.exec(`cp /typed.${extension} /renamed.bin && ssconvert --set 'B2=9' /renamed.bin /imported.csv && cat /imported.csv`);
      if (renamed.exitCode || renamed.stderr || renamed.stdout !== imported.stdout) throw new Error(JSON.stringify(renamed));
    }
    const importer = await shell.exec("ssconvert -I missing '/source sheet.csv' /imported.csv");
    if (importer.exitCode !== 1 || importer.stderr !== "Unknown importer 'missing'.\nTry --list-importers to see a list of possibilities.\n") throw new Error(JSON.stringify(importer));
    const dif = await shell.exec("ssconvert '/source sheet.csv' /sheet.dif && ssconvert /sheet.dif /imported.csv && cat /imported.csv");
    if (dif.exitCode || dif.stderr || dif.stdout !== "Name,Value,Total\nAda,2,5\n") throw new Error(JSON.stringify(dif));
    await writeFuseFile(shell.fs, "/sheet.slk", toByteSource('ID;PExample\nP;P0.00\nF;X1;Y1;P0\nC;K7\nC;X2;K99;ERC[-1]+1\nE\n'));
    for (const [args, expected] of [["", "7.00,99\n"], ["--recalc", "7.00,8\n"]]) {
      const sylk = await shell.exec(`ssconvert ${args} -O format=preserve /sheet.slk /sylk.csv && cat /sylk.csv`);
      if (sylk.exitCode || sylk.stdout !== expected || sylk.stderr !== "1:Unknown directive 'ID;PExample'\n") throw new Error(JSON.stringify(sylk));
    }
    await writeFuseFile(shell.fs, "/full.slk", toByteSource('ID;PExample\nP;P0.00\nF;D0L;P0\nC;X1;Y1;K7\nE\n'));
    const fullStyle = await shell.exec("ssconvert /full.slk /full.ods && unzip -p /full.ods content.xml");
    if (fullStyle.exitCode || fullStyle.stderr !== "1:Unknown directive 'ID;PExample'\n" ||
        !fullStyle.stdout.includes('table:number-rows-repeated="65535"') ||
        !fullStyle.stdout.includes('table:style-name="ce0" table:number-columns-repeated="256"')) throw new Error(JSON.stringify(fullStyle));
    const fullXlsx = await shell.exec("ssconvert /full.slk /full.xlsx && ssconvert -O format=preserve /full.xlsx /full.csv && cat /full.csv");
    if (fullXlsx.exitCode || fullXlsx.stdout !== "7.00\n" || fullXlsx.stderr !== "1:Unknown directive 'ID;PExample'\n") throw new Error(JSON.stringify(fullXlsx));
    const sylkExport = await shell.exec("ssconvert '/source sheet.csv' /export.slk && cat /export.slk");
    if (sylkExport.exitCode || sylkExport.stderr || !sylkExport.stdout.startsWith("ID;PGnumeric;N;E\r\n") ||
        !sylkExport.stdout.includes("C;X3;K5;ERC[-1]+3\r\n")) throw new Error(JSON.stringify(sylkExport));
    const gnumeric = await shell.exec("ssconvert '/source sheet.csv' /export.xml && cat /export.xml");
    if (gnumeric.exitCode || gnumeric.stderr || !gnumeric.stdout.startsWith('<?xml version="1.0" encoding="UTF-8"?>') ||
        !gnumeric.stdout.includes('<gnm:Cell Row="1" Col="2">=B2+3</gnm:Cell>')) throw new Error(JSON.stringify(gnumeric));
    const compressed = await shell.exec("ssconvert '/source sheet.csv' /export.gnumeric && gzip -dc /export.gnumeric");
    if (compressed.exitCode || compressed.stderr || compressed.stdout !== gnumeric.stdout) throw new Error(JSON.stringify(compressed));
    for (const extension of ["xml", "gnumeric"]) {
      const imported = await shell.exec(`ssconvert /export.${extension} /xml-import.csv && cat /xml-import.csv`);
      if (imported.exitCode || imported.stderr || imported.stdout !== "Name,Value,Total\nAda,2,5\n") throw new Error(JSON.stringify(imported));
    }
    await writeFuseFile(shell.fs, "/legacy.xml", toByteSource('<gmr:Workbook xmlns:gmr="http://www.gnome.org/gnumeric/v3"><gmr:Sheets><gmr:Sheet><gmr:Name>Data</gmr:Name><gmr:Styles><gmr:StyleRegion startRow="0" startCol="0" endRow="0" endCol="1"><gmr:Style Format="0.00"><gmr:Font Bold="1">Sans</gmr:Font></gmr:Style></gmr:StyleRegion><gmr:StyleRegion startRow="0" startCol="0" endRow="0" endCol="1"><gmr:Style><gmr:Font Italic="1"/></gmr:Style></gmr:StyleRegion></gmr:Styles><gmr:Cells><gmr:Cell Row="0" Col="0" ValueType="40">2.5</gmr:Cell></gmr:Cells></gmr:Sheet></gmr:Sheets></gmr:Workbook>'));
    const legacy = await shell.exec("ssconvert /legacy.xml /modern.xml && ssconvert --set B1=9.5 /modern.xml /legacy.xlsx && ssconvert -O format=preserve /legacy.xlsx /legacy.csv && cat /legacy.csv");
    if (legacy.exitCode || legacy.stderr || legacy.stdout !== "2.50,9.5\n") throw new Error(JSON.stringify(legacy));
    await writeFuseFile(shell.fs, "/diagonal.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:Styles><g:StyleRegion startRow="0" startCol="0" endRow="0" endCol="0"><g:Style><g:StyleBorder><g:Diagonal Style="1" Color="FFFF:0:0"/><g:Rev-Diagonal Style="2" Color="0:0:FFFF"/></g:StyleBorder></g:Style></g:StyleRegion></g:Styles><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const diagonal = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /diagonal.xml /diagonal.xlsx && unzip -p /diagonal.xlsx xl/styles.xml`);
      if (diagonal.exitCode || diagonal.stderr || !diagonal.stdout.includes('diagonalUp="1" diagonalDown="1"') ||
          !diagonal.stdout.includes('<diagonal style="thin"><color rgb="FFFF0000"/></diagonal>') ||
          !diagonal.stdout.includes('<diagonal style="medium"><color rgb="FF0000FF"/></diagonal>')) throw new Error(JSON.stringify(diagonal));
    }
    await writeFuseFile(shell.fs, "/validation.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:Styles><g:StyleRegion startRow="0" startCol="0" endRow="2" endCol="0"><g:Style><g:Validation Type="GNM_VALIDATION_TYPE_AS_INT" Operator="GNM_VALIDATION_OP_BETWEEN" Style="GNM_VALIDATION_STYLE_WARNING" AllowBlank="1" UseDropdown="1"><g:Expression0>1</g:Expression0><g:Expression1>9</g:Expression1></g:Validation><g:InputMessage Title="Hint" Message="Choose a number"/></g:Style></g:StyleRegion></g:Styles><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const validation = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /validation.xml /validation.xlsx && ssconvert --set A1=7 /validation.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml`);
      if (validation.exitCode || validation.stderr || !validation.stdout.includes('<dataValidations count="1"><dataValidation type="whole" errorStyle="warning" allowBlank="1" showDropDown="0" showInputMessage="1" showErrorMessage="1" promptTitle="Hint" prompt="Choose a number" sqref="A1:A3"><formula1>1</formula1><formula2>9</formula2></dataValidation></dataValidations>')) throw new Error(JSON.stringify(validation));
    }
    await writeFuseFile(shell.fs, "/conditional.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:Styles><g:StyleRegion startRow="0" startCol="0" endRow="2" endCol="0"><g:Style><g:Condition Operator="4"><g:Expression0>1</g:Expression0><g:Style Back="FFFF:0:0" Shade="1"><g:Font Bold="1"/></g:Style></g:Condition></g:Style></g:StyleRegion></g:Styles><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const conditional = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /conditional.xml /conditional.xlsx && ssconvert --set A1=7 /conditional.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml && unzip -p /retained.xlsx xl/styles.xml`);
      if (conditional.exitCode || conditional.stderr || !conditional.stdout.includes('<conditionalFormatting sqref="A1:A3"><cfRule type="cellIs" dxfId="0" priority="1" stopIfTrue="1" operator="greaterThan"><formula>1</formula></cfRule></conditionalFormatting>') || !conditional.stdout.includes('<dxfs count="1"><dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFF0000"/></patternFill></fill><font><b val="1"/></font></dxf></dxfs>')) throw new Error(JSON.stringify(conditional));
    }
    await writeFuseFile(shell.fs, "/breaks.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:PrintInformation><g:hPageBreaks><g:break pos="3" type="manual"/></g:hPageBreaks><g:vPageBreaks><g:break pos="7" type="data-slice"/></g:vPageBreaks></g:PrintInformation><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const breaks = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /breaks.xml /breaks.xlsx && ssconvert --set A1=7 /breaks.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml`);
      if (breaks.exitCode || breaks.stderr || !breaks.stdout.includes('<rowBreaks count="1"><brk id="3" max="16383" man="1"/></rowBreaks><colBreaks count="1"><brk id="7" max="1048575" pt="1"/></colBreaks>')) throw new Error(JSON.stringify(breaks));
    }
    await writeFuseFile(shell.fs, "/print.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:PrintInformation><g:titles value="1"/><g:grid value="1"/><g:hcenter value="1"/><g:vcenter value="1"/><g:paper>na_letter</g:paper><g:orientation>landscape</g:orientation><g:first_page_number value="7"/><g:Scale type="fit" rows="3" cols="2" percentage="72.5"/></g:PrintInformation><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const print = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /print.xml /print.xlsx && ssconvert --set A1=7 /print.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml`);
      if (print.exitCode || print.stderr || !print.stdout.includes('<printOptions headings="1" gridLines="1" horizontalCentered="1" verticalCentered="1"/>') || !print.stdout.includes('fitToHeight="3" fitToWidth="2" orientation="landscape" pageOrder="downThenOver" paperSize="1" scale="72.5" firstPageNumber="7" useFirstPageNumber="1"')) throw new Error(JSON.stringify(print));
    }
    await writeFuseFile(shell.fs, "/view.xml", toByteSource('<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet DisplayFormulas="1" HideGrid="1" HideZero="-0" RTL_Layout="1"><g:Name>Data</g:Name><g:Zoom>1.25</g:Zoom><g:Cells><g:Cell Row="0" Col="0" ValueType="40">2.5</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>'));
    for (const edition of ["xlsx", "xlsx2"]) {
      const view = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} /view.xml /view.xlsx && ssconvert --set A1=7 /view.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml`);
      if (view.exitCode || view.stderr || !view.stdout.includes('<sheetView workbookViewId="0" zoomScale="125" tabSelected="1" showFormulas="1" showZeros="1" showGridLines="0" rightToLeft="1">')) throw new Error(JSON.stringify(view));
    }
    const unpacked = await shell.exec("mkdir /format; unzip -q /view.xlsx -d /format");
    if (unpacked.exitCode || unpacked.stderr) throw new Error(JSON.stringify(unpacked));
    const sheetPath = "/format/xl/worksheets/sheet1.xml";
    const format = '<sheetFormatPr baseColWidth="12" defaultRowHeight="15" customHeight="1" thickTop="1"/>';
    const worksheet = new TextDecoder().decode(await readFuseFile(shell.fs, sheetPath));
    await writeFuseFile(shell.fs, sheetPath, toByteSource(worksheet.replace('<sheetFormatPr defaultColWidth="9.142307692307693" defaultRowHeight="12.75"/>', format)));
    const packed = await shell.exec("(cd /format && zip -qr /format.xlsx .)");
    if (packed.exitCode || packed.stderr) throw new Error(JSON.stringify(packed));
    for (const edition of ["xlsx", "xlsx2"]) {
      const retained = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} --set A1=7 /format.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/worksheets/sheet1.xml`);
      if (retained.exitCode || retained.stderr || !retained.stdout.includes(format) || !retained.stdout.includes('min="257" max="16384" style="0" width="12.714242788461537"')) throw new Error(JSON.stringify(retained));
    }
    const workbookPath = "/format/xl/workbook.xml";
    const workbook = new TextDecoder().decode(await readFuseFile(shell.fs, workbookPath));
    await writeFuseFile(shell.fs, workbookPath, toByteSource(workbook.replace('</definedNames>', '<definedName name="Rate" localSheetId="0x0" xmlns:ssc="urn:poe-code:ssconvert:formulas:1" ssc:openformula="of:=[.A1]" ssc:openformula-origin="[&quot;Data&quot;,1,0]">$A$1</definedName></definedNames>')));
    await writeFuseFile(shell.fs, sheetPath, toByteSource(worksheet.replace('</sheetData>', '<row r="2"><c r="A2"><f>Rate</f><v>99</v></c></row></sheetData>')));
    const namesPacked = await shell.exec("(cd /format && zip -qr /names.xlsx .)");
    if (namesPacked.exitCode || namesPacked.stderr) throw new Error(JSON.stringify(namesPacked));
    for (const edition of ["xlsx", "xlsx2"]) {
      const names = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} --recalc --set A1=7 /names.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/workbook.xml`);
      if (names.exitCode || names.stderr || !names.stdout.includes('<definedName name="Rate" localSheetId="0" xmlns:ssc="urn:poe-code:ssconvert:formulas:1" ssc:openformula="of:=[.A1]" ssc:openformula-origin="[&quot;Data&quot;,1,0]"')) throw new Error(JSON.stringify(names));
      const values = await shell.exec("ssconvert /retained.xlsx /names.csv && cat /names.csv");
      if (values.exitCode || values.stderr || values.stdout !== "7\n7\n") throw new Error(JSON.stringify(values));
    }
    const calcStart = workbook.indexOf('<calcPr');
    const calcEnd = workbook.indexOf('/>', calcStart) + 2;
    await writeFuseFile(shell.fs, workbookPath, toByteSource(workbook.slice(0, calcStart) + '<calcPr calcMode="manual" iterate="true" iterateCount="0x10" iterateDelta="0.25"/>' + workbook.slice(calcEnd)));
    await writeFuseFile(shell.fs, sheetPath, toByteSource(worksheet));
    const calcPacked = await shell.exec("(cd /format && zip -qr /calculation.xlsx .)");
    if (calcPacked.exitCode || calcPacked.stderr) throw new Error(JSON.stringify(calcPacked));
    for (const edition of ["xlsx", "xlsx2"]) {
      const settings = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} --set A1=7 /calculation.xlsx /retained.xlsx && unzip -p /retained.xlsx xl/workbook.xml`);
      if (settings.exitCode || settings.stderr || !settings.stdout.includes('<calcPr calcMode="manual" iterate="1" iterateCount="16" iterateDelta="0.25"/>')) throw new Error(JSON.stringify(settings));
    }
    const corePath = "/format/docProps/core.xml";
    const core = new TextDecoder().decode(await readFuseFile(shell.fs, corePath));
    await writeFuseFile(shell.fs, corePath, toByteSource(core.replace('/>', '><dc:title>Budget &amp; forecast</dc:title><cp:keywords>one  two</cp:keywords><cp:revision>001</cp:revision></cp:coreProperties>')));
    const propertiesPacked = await shell.exec("(cd /format && zip -qr /properties.xlsx .)");
    if (propertiesPacked.exitCode || propertiesPacked.stderr) throw new Error(JSON.stringify(propertiesPacked));
    for (const edition of ["xlsx", "xlsx2"]) {
      const properties = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} --set A1=7 /properties.xlsx /retained.xlsx && unzip -p /retained.xlsx docProps/core.xml`);
      if (properties.exitCode || properties.stderr || !properties.stdout.includes('<cp:keywords>one two</cp:keywords><dc:title>Budget &amp; forecast</dc:title><cp:revision>001</cp:revision>')) throw new Error(JSON.stringify(properties));
    }
    const metadata = await shell.exec("ssconvert /properties.xlsx /properties.xml && cat /properties.xml");
    if (metadata.exitCode || metadata.stderr || !metadata.stdout.includes('<meta:keyword>one</meta:keyword>') || !metadata.stdout.includes('<dc:title>Budget &amp; forecast</dc:title>')) throw new Error(JSON.stringify(metadata));
    await writeFuseFile(shell.fs, "/properties.xml", toByteSource(metadata.stdout.replace('<dc:title>Budget &amp; forecast</dc:title>', '<dc:title>Budget &amp; forecast</dc:title><meta:user-defined meta:name="project">Launch</meta:user-defined><meta:user-defined meta:name="gsf:page-count" meta:value-type="float">3</meta:user-defined><meta:user-defined meta:name="approved" meta:value-type="boolean">true</meta:user-defined><meta:user-defined meta:name="amount" meta:value-type="float">\ufeff7\ufeff</meta:user-defined><meta:user-defined meta:name="large" meta:value-type="float">0x100000000000000000</meta:user-defined>')));
    for (const edition of ["xlsx", "xlsx2"]) {
      const custom = await shell.exec(`ssconvert -T Gnumeric_Excel:${edition} --set A1=7 /properties.xml /retained.xlsx && unzip -p /retained.xlsx docProps/custom.xml && unzip -p /retained.xlsx docProps/app.xml`);
      if (custom.exitCode || !custom.stdout.includes('name="project"><vt:lpwstr>Launch</vt:lpwstr>') || !custom.stdout.includes('name="approved"><vt:bool>true</vt:bool>') || !custom.stdout.includes('<Pages>3</Pages>') || !custom.stdout.includes('name="amount"><vt:decimal>7</vt:decimal>') || !custom.stdout.includes('name="large"><vt:decimal>295147905179352830000</vt:decimal>')) throw new Error(JSON.stringify(custom));
    }
    const customXml = await shell.exec("ssconvert /properties.xml /retained.xml && cat /retained.xml");
    if (customXml.exitCode || !customXml.stdout.includes('<meta:user-defined meta:name="project" meta:value-type="string">Launch</meta:user-defined>')) throw new Error(JSON.stringify(customXml));
    await shell.exec("mkdir /odsprint");
    await writeFuseFile(shell.fs, "/odsprint/mimetype", toByteSource("application/vnd.oasis.opendocument.spreadsheet"));
    await writeFuseFile(shell.fs, "/odsprint/content.xml", toByteSource('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><office:automatic-styles><style:style style:name="Page" style:family="table" style:master-page-name="Master"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="Page"><table:table-row><table:table-cell office:value-type="float" office:value="3"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>'));
    await writeFuseFile(shell.fs, "/odsprint/styles.xml", toByteSource('<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties style:print-orientation="landscape" fo:margin-left="0.5in" style:scale-to="80%"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Master" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>'));
    const odsPrintPacked = await shell.exec("(cd /odsprint && zip -qr /print.ods .)");
    if (odsPrintPacked.exitCode || odsPrintPacked.stderr) throw new Error(JSON.stringify(odsPrintPacked));
    for (const extension of ["xml", "gnumeric"]) {
      const print = await shell.exec(`ssconvert --set A1=9 /print.ods /print.${extension} && ${extension === "xml" ? "cat" : "gzip -dc"} /print.${extension}`);
      if (print.exitCode || print.stderr !== `Label ranges and automatic label lookup are omitted by Gnumeric_XmlIO:sax${extension === "xml" ? ":0" : ""}\n` || !print.stdout.includes('<gnm:orientation>landscape</gnm:orientation>') || !print.stdout.includes('<gnm:left Points="36" PrefUnit="cm"/>') || !print.stdout.includes('<gnm:Scale type="percentage" percentage="80"/>')) throw new Error(JSON.stringify(print));
    }
    const reopenedPrint = await shell.exec("ssconvert /print.xml /print-reopened.xml && cat /print-reopened.xml");
    if (reopenedPrint.exitCode || reopenedPrint.stderr || !reopenedPrint.stdout.includes('<gnm:left Points="36" PrefUnit="mm"/>')) throw new Error(JSON.stringify(reopenedPrint));
    const numericPrintStyles = new TextDecoder().decode(await readFuseFile(shell.fs, "/odsprint/styles.xml")).replace('style:scale-to="80%"', 'style:scale-to="\u00852\u0085%"');
    await writeFuseFile(shell.fs, "/odsprint/styles.xml", toByteSource(numericPrintStyles));
    const numericPrint = await shell.exec("(cd /odsprint && zip -qr /print-numeric.ods .) && ssconvert /print-numeric.ods /print-numeric.xlsx && unzip -p /print-numeric.xlsx xl/worksheets/sheet1.xml");
    if (numericPrint.exitCode || !numericPrint.stderr.startsWith("Label ranges and automatic label lookup are omitted by Gnumeric_Excel:xlsx2\n") || !numericPrint.stdout.includes('scale="NaN"')) throw new Error(JSON.stringify(numericPrint));
    const retainedPrint = await shell.exec("ssconvert /print-numeric.ods /print-retained.ods && unzip -p /print-retained.ods styles.xml");
    if (retainedPrint.exitCode || retainedPrint.stderr || retainedPrint.stdout.split('style:scale-to="\u00852\u0085%"').length !== 3) throw new Error(JSON.stringify(retainedPrint));
    const labelContent = new TextDecoder().decode(await readFuseFile(shell.fs, "/odsprint/content.xml"))
      .replace('<office:spreadsheet>', '<office:spreadsheet><table:calculation-settings table:automatic-find-labels="false"/>')
      .replace('</office:spreadsheet>', '<table:label-ranges><table:label-range table:label-cell-range-address="Sheet1.A1" table:data-cell-range-address="Sheet1.A4:.A70001" table:orientation="column"/></table:label-ranges></office:spreadsheet>');
    await writeFuseFile(shell.fs, "/odsprint/content.xml", toByteSource(labelContent));
    const labels = await shell.exec("(cd /odsprint && zip -qr /labels.ods .) && ssconvert --set A1=9 /labels.ods /labels-copy.ods && unzip -p /labels-copy.ods content.xml");
    if (labels.exitCode || labels.stderr || !labels.stdout.includes('table:data-cell-range-address="$\'Sheet1\'.$A$4:.$A$70001"')) throw new Error(JSON.stringify(labels));
    const omittedLabels = await shell.exec("ssconvert /labels-copy.ods /labels.xml");
    if (omittedLabels.exitCode || omittedLabels.stderr !== "Label ranges and automatic label lookup are omitted by Gnumeric_XmlIO:sax:0\n") throw new Error(JSON.stringify(omittedLabels));
    await writeFuseFile(shell.fs, "/odsprint/content.xml", toByteSource(labelContent.replace('table:orientation="column"', 'table:orientation="diagonal"')));
    const invalidLabels = await shell.exec("(cd /odsprint && zip -qr /invalid-labels.ods .) && ssconvert /invalid-labels.ods /invalid-labels.xml");
    if (invalidLabels.exitCode !== 1 || invalidLabels.stderr !== "E Invalid OpenDocument: invalid label range\n") throw new Error(JSON.stringify(invalidLabels));
    const formulaLabels = labelContent
      .replace('<table:table-cell office:value-type="float" office:value="3"/>', `<table:table-cell office:value-type="string" office:string-value="Sales"/><table:table-cell table:formula="of:=SUM('Sales')" office:value="999"/>`)
      .replace('</table:table>', '<table:table-row/><table:table-row/><table:table-row><table:table-cell office:value="2"/></table:table-row><table:table-row><table:table-cell office:value="3"/></table:table-row></table:table>');
    await writeFuseFile(shell.fs, "/odsprint/content.xml", toByteSource(formulaLabels));
    const labelValues = await shell.exec("(cd /odsprint && zip -qr /formula-labels.ods .) && ssconvert /formula-labels.ods /label-values.csv && cat /label-values.csv");
    if (labelValues.exitCode || labelValues.stderr !== "Label ranges and automatic label lookup are omitted by Gnumeric_stf:stf_csv\n" || labelValues.stdout !== "Sales,5\n,\n,\n2,\n3,\n") throw new Error(JSON.stringify(labelValues));
    const renamedLabel = await shell.exec(`ssconvert --set A4=9 --set A1=Revenue /formula-labels.ods /renamed-label.ods && unzip -p /renamed-label.ods content.xml`);
    if (renamedLabel.exitCode || renamedLabel.stderr || !renamedLabel.stdout.includes(`table:formula="of:=SUM('Revenue')" office:value-type="float" office:value="12"`)) throw new Error(JSON.stringify(renamedLabel));
    const rejectedLabel = await shell.exec("ssconvert /renamed-label.ods /label.xml");
    if (rejectedLabel.exitCode !== 1 || rejectedLabel.stderr !== "Label ranges and automatic label lookup are omitted by Gnumeric_XmlIO:sax:0\nUnsupported ssconvert feature: live label reference in Gnumeric output\n") throw new Error(JSON.stringify(rejectedLabel));
    const calcLabels = formulaLabels.slice(0, formulaLabels.indexOf("<office:body>")) + `<office:body><office:spreadsheet xmlns:oooc="http://openoffice.org/2004/calc"><table:calculation-settings table:automatic-find-labels="true"/><table:table table:name="Data"><table:table-row><table:table-cell office:value-type="string" office:string-value="Sales"/><table:table-cell office:value-type="float" office:value="2"/><table:table-cell/><table:table-cell office:value-type="float" office:value="3"/><table:table-cell office:value-type="float" office:value="7"/></table:table-row><table:table-row/><table:table-row/><table:table-row/><table:table-row><table:table-cell/><table:table-cell/><table:table-cell table:formula="oooc:=SUM('Sales')" office:value-type="float" office:value="999"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
    await writeFuseFile(shell.fs, "/odsprint/content.xml", toByteSource(calcLabels));
    const calcValues = await shell.exec("(cd /odsprint && zip -qr /calc-labels.ods .) && ssconvert /calc-labels.ods /calc-values.csv && cat /calc-values.csv");
    if (calcValues.exitCode || calcValues.stderr !== labelValues.stderr || calcValues.stdout !== "Sales,2,,3,7\n,,,,\n,,,,\n,,,,\n,,2,,\n") throw new Error(JSON.stringify(calcValues));
    const editedCalc = await shell.exec("ssconvert --set B1=9 --set A1=Revenue /calc-labels.ods /calc-edited.csv && cat /calc-edited.csv");
    if (editedCalc.exitCode || editedCalc.stderr !== labelValues.stderr || editedCalc.stdout !== "Revenue,9,,3,7\n,,,,\n,,,,\n,,,,\n,,9,,\n") throw new Error(JSON.stringify(editedCalc));
    const calcExport = await shell.exec("ssconvert /calc-labels.ods /calc-copy.ods");
    if (calcExport.exitCode !== 1 || calcExport.stderr !== "Unsupported ssconvert feature: live label identity in OpenDocument output\n") throw new Error(JSON.stringify(calcExport));
    for (const label of ["@column:A$1", "@column.value.odf:A$1"]) {
      const reference = await shell.exec(`ssconvert --set 'B1==SUM(${label})' /formula-labels.ods /reference.csv && cat /reference.csv`);
      if (reference.exitCode || reference.stderr !== labelValues.stderr || reference.stdout !== labelValues.stdout) throw new Error(JSON.stringify(reference));
      const indirectRange = await shell.exec(`ssconvert --set 'B1==SUM(INDIRECT("(${label})"))' /formula-labels.ods /indirect-range.csv && cat /indirect-range.csv`);
      if (indirectRange.exitCode || indirectRange.stderr !== labelValues.stderr || indirectRange.stdout !== labelValues.stdout) throw new Error(JSON.stringify(indirectRange));
      const indirectScalar = await shell.exec(`ssconvert --set 'B4==SUM(INDIRECT("${label}"))' /formula-labels.ods /indirect-scalar.csv && cat /indirect-scalar.csv`);
      if (indirectScalar.exitCode || indirectScalar.stderr !== labelValues.stderr || indirectScalar.stdout !== "Sales,5\n,\n,\n2,2\n3,\n") throw new Error(JSON.stringify(indirectScalar));
    }
    const explicitRow = await shell.exec("ssconvert --set 'C5==SUM(@range:$A1->B1:E1)' /calc-labels.ods /explicit-row.csv && cat /explicit-row.csv");
    if (explicitRow.exitCode || explicitRow.stderr !== labelValues.stderr || explicitRow.stdout !== "Sales,2,,3,7\n,,,,\n,,,,\n,,,,\n,,12,,\n") throw new Error(JSON.stringify(explicitRow));
    const multipleLabels = await shell.exec("ssconvert --set 'B1==SUM(@range.array.multi:{C$1;A$1}->A2:A5)' /formula-labels.ods /multiple-labels.csv && cat /multiple-labels.csv");
    if (multipleLabels.exitCode || multipleLabels.stderr !== labelValues.stderr || multipleLabels.stdout !== labelValues.stdout) throw new Error(JSON.stringify(multipleLabels));
    const liveNamesXml = '<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Names><g:Name><g:name>Total</g:name><g:value>$A$1</g:value><g:position>C3</g:position></g:Name><g:Name><g:name>Nested</g:name><g:value>SUM(Total)</g:value></g:Name></g:Names><g:Sheets>' + ["Data", "Other"].map((name, index) => `<g:Sheet><g:Name>${name}</g:Name><g:Cells><g:Cell Row="0" Col="0" ValueType="40">${2 + 100 * index}</g:Cell><g:Cell Row="0" Col="1" ValueType="40">${7 + 100 * index}</g:Cell><g:Cell Row="1" Col="0" ValueType="40">${3 + 100 * index}</g:Cell><g:Cell Row="1" Col="1" ValueType="40">${11 + 100 * index}</g:Cell></g:Cells></g:Sheet>`).join("") + '</g:Sheets></g:Workbook>';
    await writeFuseFile(shell.fs, "/live-names.xml", toByteSource(liveNamesXml));
    const liveCopy = await shell.exec(`ssconvert --set 'C3:D4==@name.relative[0,0,0]:"Total"' /live-names.xml /live-copy.csv && cat /live-copy.csv`);
    if (liveCopy.exitCode || liveCopy.stderr || liveCopy.stdout !== "2,7,,\n3,11,,\n,,2,7\n,,3,11\n") throw new Error(JSON.stringify(liveCopy));
    const liveMapped = await shell.exec(`ssconvert --set 'C3==@name.relative[1,1,0].sheets["Data","Other"]:"Nested"' /live-names.xml /live-mapped.csv && cat /live-mapped.csv`);
    if (liveMapped.exitCode || liveMapped.stderr || liveMapped.stdout !== "2,7,\n3,11,\n,,111\n") throw new Error(JSON.stringify(liveMapped));
    await writeFuseFile(shell.fs, "/live-edited.xml", toByteSource(liveNamesXml.replace('$A$1', '$B$1')));
    const liveDefinition = await shell.exec(`ssconvert --set 'C3==@name.absolute[0,0,0]:"Total"' /live-edited.xml /live-definition.csv && cat /live-definition.csv`);
    if (liveDefinition.exitCode || liveDefinition.stderr || liveDefinition.stdout !== "2,7,\n3,11,\n,,7\n") throw new Error(JSON.stringify(liveDefinition));
    const liveExport = await shell.exec(`ssconvert --set 'C3==@name.relative[0,0,0]:"Total"' /live-names.xml /live-export.ods`);
    if (liveExport.exitCode !== 1 || liveExport.stderr !== "Unsupported ssconvert feature: live name relocation in target grammar\n") throw new Error(JSON.stringify(liveExport));
    await writeFuseFile(shell.fs, "/global-names.xml", toByteSource(liveNamesXml.replace('<g:Name>Data</g:Name>', '<g:Name>Data</g:Name><g:Names><g:Name><g:name>Total</g:name><g:value>42</g:value></g:Name></g:Names>')));
    for (const [formula, value] of [["[]Total", "2"], ["Total", "42"]]) {
      const scopedName = await shell.exec(`ssconvert --set 'C3==${formula}' /global-names.xml /global-name.csv && cat /global-name.csv`);
      if (scopedName.exitCode || scopedName.stderr || scopedName.stdout !== `2,7,\n3,11,\n,,${value}\n`) throw new Error(JSON.stringify(scopedName));
    }
    await writeFuseFile(shell.fs, "/global-cell-name.xml", toByteSource(liveNamesXml.replace('<g:name>Total</g:name>', '<g:name>A1</g:name>')));
    const copiedGlobal = await shell.exec("ssconvert --set 'C3:D4==[]A1' /global-cell-name.xml /global-copy.csv && cat /global-copy.csv");
    if (copiedGlobal.exitCode || copiedGlobal.stderr || copiedGlobal.stdout !== "2,7,,\n3,11,,\n,,2,2\n,,2,2\n") throw new Error(JSON.stringify(copiedGlobal));
    const globalExport = await shell.exec("ssconvert --set 'C3==[]Total' /global-names.xml /global-export.ods");
    if (globalExport.exitCode !== 1 || globalExport.stderr !== "Unsupported ssconvert feature: global formula name in target grammar\n") throw new Error(JSON.stringify(globalExport));
    const orderedNamesXml = liveNamesXml.replace('</g:Cells>', '<g:Cell Row="3" Col="2">=Seed</g:Cell><g:Cell Row="3" Col="2" ValueType="40">42</g:Cell><g:Cell Row="2" Col="2">=[]Seed</g:Cell><g:Cell Row="4" Col="2" ExprID="7">=[]Missing</g:Cell><g:Cell Row="5" Col="2" ExprID="7"/></g:Cells>');
    await writeFuseFile(shell.fs, "/ordered-names.xml", toByteSource(orderedNamesXml));
    const orderedNames = await shell.exec("ssconvert --recalc /ordered-names.xml /ordered-names.csv && cat /ordered-names.csv");
    if (orderedNames.exitCode || orderedNames.stderr !== "Unparsable expression for C5: =[]Missing (Name 'Missing' does not exist in workbook)\n" || orderedNames.stdout !== "2,7,\n3,11,\n,,#NAME?\n,,42\n,,[]Missing\n,,[]Missing\n") throw new Error(JSON.stringify(orderedNames));
    const sheetOrderXml = '<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:SheetNameIndex><g:SheetName g:Cols="256" g:Rows="65536">Data</g:SheetName><g:SheetName g:Cols="256" g:Rows="65536">Other</g:SheetName></g:SheetNameIndex><g:Sheets><g:Sheet><g:Name>Other</g:Name><g:Cells><g:Cell Row="0" Col="0">=Seed</g:Cell></g:Cells></g:Sheet><g:Sheet><g:Name>Data</g:Name><g:Cells><g:Cell Row="0" Col="0">=[]Seed</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>';
    await writeFuseFile(shell.fs, "/sheet-order.xml", toByteSource(sheetOrderXml));
    const sheetOrder = await shell.exec("ssconvert --recalc /sheet-order.xml /sheet-order.csv && cat /sheet-order.csv");
    if (sheetOrder.exitCode || sheetOrder.stderr || sheetOrder.stdout !== "#NAME?\n") throw new Error(JSON.stringify(sheetOrder));
    await writeFuseFile(shell.fs, "/future-sheet.xml", toByteSource("<g:Workbook xmlns:g=\"http://www.gnome.org/gnumeric/v6\"><g:Sheets><g:Sheet><g:Name>Data</g:Name><g:Cells><g:Cell Row=\"0\" Col=\"0\">=OTHER!Seed</g:Cell></g:Cells></g:Sheet><g:Sheet><g:Name>Other</g:Name><g:Cells><g:Cell Row=\"0\" Col=\"0\" ValueType=\"40\">42</g:Cell></g:Cells></g:Sheet></g:Sheets></g:Workbook>"));
    const futureSheet = await shell.exec("ssconvert --recalc /future-sheet.xml /future-sheet.csv && cat /future-sheet.csv");
    if (futureSheet.exitCode || futureSheet.stdout !== "OTHER!Seed\n" || futureSheet.stderr !== "Unparsable expression for A1: =OTHER!Seed (Unknown sheet 'OTHER')\n") throw new Error(JSON.stringify(futureSheet));
    await writeFuseFile(shell.fs, "/array-missing.xml", toByteSource(liveNamesXml.replace('</g:Cells>', '<g:Cell Row="2" Col="2" Rows="2" Cols="1" ExprID="7">=[]Missing</g:Cell><g:Cell Row="4" Col="2" ExprID="7"/></g:Cells>')));
    const arrayMissing = await shell.exec("ssconvert --recalc /array-missing.xml /array-missing.csv && cat /array-missing.csv");
    if (arrayMissing.exitCode || arrayMissing.stderr || arrayMissing.stdout !== "2,7,\n3,11,\n,,#NAME?\n,,#NAME?\n,,#NAME?\n") throw new Error(JSON.stringify(arrayMissing));
    const lateLocalXml = liveNamesXml.replace('</g:Cells>', '<g:Cell Row="2" Col="2" Rows="2" Cols="1">=Total</g:Cell></g:Cells><g:Names><g:Name><g:name>Total</g:name><g:value>42</g:value></g:Name></g:Names>');
    await writeFuseFile(shell.fs, "/late-local.xml", toByteSource(lateLocalXml));
    const lateLocal = await shell.exec("ssconvert --recalc /late-local.xml /late-local.csv && cat /late-local.csv");
    if (lateLocal.exitCode || lateLocal.stderr || lateLocal.stdout !== "2,7,\n3,11,\n,,2\n,,2\n") throw new Error(JSON.stringify(lateLocal));
    const printCsv = await shell.exec("ssconvert /print.ods /print.csv");
    if (printCsv.exitCode || printCsv.stderr !== "Label ranges and automatic label lookup are omitted by Gnumeric_stf:stf_csv\n") throw new Error(JSON.stringify(printCsv));
    const retainedLookup = await shell.exec("ssconvert /print-retained.ods /print-retained.csv");
    if (retainedLookup.exitCode || retainedLookup.stderr !== printCsv.stderr) throw new Error(JSON.stringify(retainedLookup));
    await writeFuseFile(shell.fs, "/drawing.svg", toByteSource('<svg width="2" height="1"><rect width="2" height="1" fill="red"/></svg>'));
    const drawing = await shell.exec("rsvg-convert /drawing.svg -o /drawing.png && convert /drawing.png /drawing.ppm && chmod 640 /drawing.ppm && ls -l /drawing.ppm");
    if (drawing.exitCode || drawing.stderr || !drawing.stdout.startsWith("-rw-r----- 1 0 0 17 ")) throw new Error(JSON.stringify(drawing));
    const pixels = await readFuseFile(shell.fs, "/drawing.ppm");
    const expected = [80, 54, 10, 50, 32, 49, 10, 50, 53, 53, 10, 255, 0, 0, 255, 0, 0];
    if (pixels.length !== expected.length || pixels.some((byte, index) => byte !== expected[index])) throw new Error("SVG pixel mismatch");
    await writeFuseFile(shell.fs, "/captions.srt", toByteSource("1\n00:00:01,235 --> 00:00:02,500\nFirst\ncontinuation\n"));
    const lyrics = await shell.exec("ffmpeg -i /captions.srt -bitexact -metadata title=Song /lyrics.lrc && cat /lyrics.lrc");
    if (lyrics.exitCode || lyrics.stderr || lyrics.stdout !== "[ti:Song]\n\n[00:01.24]First\n[00:01.24]continuation\n") throw new Error(JSON.stringify(lyrics));
    const captions = await shell.exec("ffmpeg -i /lyrics.lrc -f webvtt -");
    if (captions.exitCode || captions.stderr || captions.stdout !== "WEBVTT\n\n00:01.240 --> 00:01.240\nFirst\n\n00:01.240 --> 1193:02:48.535\ncontinuation\n") throw new Error(JSON.stringify(captions));
    const container = await shell.exec("ffmpeg -i /lyrics.lrc /lyrics.mkv && ffprobe -show_entries stream=codec_name -of csv=p=0 /lyrics.mkv && ffmpeg -i /lyrics.mkv -bitexact -f lrc -");
    if (container.exitCode || container.stderr || container.stdout !== "ass\n[ti:Song]\n\n[00:01.24]First\n[00:01.24]continuation\n") throw new Error(JSON.stringify(container));
    await writeFuseFile(shell.fs, "/styled.lrc", toByteSource("[00:01.00]{\\i1}text\n[00:05.00]end\n"));
    const styled = await shell.exec("ffmpeg -i /styled.lrc -c:s mov_text -t 4 /styled.mp4 && ffmpeg -i /styled.mp4 -bitexact -f lrc -");
    if (styled.exitCode || styled.stderr || !styled.stdout.endsWith("[00:01.00]\\<i>text</i>\n")) throw new Error(JSON.stringify(styled));
    const repeated = await shell.exec("ffmpeg -stream_loop 1 -i /styled.mp4 -f webvtt -");
    if (repeated.exitCode || repeated.stderr || repeated.stdout !== "WEBVTT\n\n00:01.000 --> 00:05.000\n\\<i>text</i>\n\n00:06.000 --> 00:10.000\n\\<i>text</i>\n") throw new Error(JSON.stringify(repeated));
    await writeFuseFile(shell.fs, "/vplayer.txt", toByteSource("0:00:01:First|line\n0:00:03:Second\n0:00:06:\n"));
    const vplayer = await shell.exec("ffprobe -show_entries stream=codec_name,time_base -of csv=p=0 /vplayer.txt && ffmpeg -i /vplayer.txt -f webvtt -");
    if (vplayer.exitCode || vplayer.stderr || vplayer.stdout !== "vplayer,1/100\nWEBVTT\n\n00:01.000 --> 00:03.000\nFirst\nline\n\n00:03.000 --> 00:06.000\nSecond\n") throw new Error(JSON.stringify(vplayer));
    for (const [format, input, base] of [
      ["stl", "$ comment\r00:00:01:00,00:00:03:00,First|line\r", "1/100"],
      ["subviewer1", "******** START SCRIPT ********\r\n[0:0:1]\r\nFirst|line\r\n[0:0:3]\r\n\r\n", "1/1"],
    ]) {
      await writeFuseFile(shell.fs, "/text-subtitles", toByteSource(input));
      const result = await shell.exec("ffprobe -show_entries stream=codec_name,time_base -of csv=p=0 /text-subtitles && ffmpeg -i /text-subtitles -f webvtt -");
      if (result.exitCode || result.stderr || result.stdout !== `${format},${base}\nWEBVTT\n\n00:01.000 --> 00:03.000\nFirst\nline\n`) throw new Error(JSON.stringify(result));
    }
    for (const [format, input, first] of [
      ["pjs", '10,30,"First|line"\n40,60,"Second"\n70,80,"End"\n', "First\nline"],
      ["mpl2", "[10][30]/First|line\n[40][60]Second\n[70][80]End\n", "<i>First</i>\nline"],
    ]) {
      await writeFuseFile(shell.fs, "/text-subtitles", toByteSource(input));
      const result = await shell.exec("ffprobe -show_entries stream=codec_name,time_base -of csv=p=0 /text-subtitles && ffmpeg -i /text-subtitles -f webvtt -");
      if (result.exitCode || result.stderr || result.stdout !== `${format},1/10\nWEBVTT\n\n00:01.000 --> 00:03.000\n${first}\n\n00:04.000 --> 00:06.000\nSecond\n\n00:07.000 --> 00:08.000\nEnd\n`) throw new Error(JSON.stringify(result));
    }
  } finally { await Promise.all([shell.dispose(), other.dispose()]); }
}

export default { test };
