import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(flags: string[], options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), errors: Uint8Array[] = [];
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(["-", "-o", "model.png", "-o", "model.html", "-o", "model.off", "--imgsize=40,30", ...flags]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource("cube(10,center=true);"),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  return { ...result, fs, stderr: new TextDecoder().decode(new Uint8Array(errors.flatMap(bytes => [...bytes]))) };
}

test.each([
  { flags: [], options: { edges: true }, count: 24 },
  { flags: ["--view=edges"], options: {}, count: 24 },
  { flags: ["--view", "edges", "--render"], options: {}, count: 36 },
  { flags: ["--view=edges"], options: { edges: false }, count: 24 },
  { flags: ["--view="], options: { edges: true }, count: 0 },
  { flags: [], options: { edges: false }, count: 0 }
])("shares edge selection between CLI, PNG and HTML: $flags $options", async ({ flags, options, count }) => {
  const result = await run(flags, options), plain = await run(flags.includes("--render") ? ["--render"] : []);
  try {
    expect(result.exitCode, result.stderr).toBe(0);
    const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
    expect(JSON.parse(html.slice(start, html.indexOf("</script>", start))).edgeVertices).toBe(count);
    const a = await readFuseFile(result.fs, "/model.png"), b = await readFuseFile(plain.fs, "/model.png");
    expect(a.every((value,index)=>value===b[index])).toBe(count === 0);
    expect(await readFuseFile(result.fs, "/model.off")).toEqual(await readFuseFile(plain.fs, "/model.off"));
  } finally { await result.fs.destroy(); await plain.fs.destroy(); }
});

test("rejects unknown views and invalid SDK edge selection", async () => {
  const result = await run(["--view=unknown"]);
  try { expect(result.exitCode).toBe(1); expect(result.stderr).toContain("unsupported view"); }
  finally { await result.fs.destroy(); }
  expect(()=>createOpenScadCommand({edges:"true" as unknown as boolean})).toThrow("edges must be a boolean");
});

test.each([
  { flags: ["--view=axes"], options: {}, axes: true, edges: false },
  { flags: [], options: { axes: true }, axes: true, edges: false },
  { flags: ["--view=axes,edges"], options: {}, axes: true, edges: true },
  { flags: ["--view=edges"], options: { axes: true }, axes: false, edges: true },
  { flags: ["--view=none"], options: { axes: true, edges: true }, axes: false, edges: false }
])("shares world-axis selection between CLI, PNG and HTML: $flags $options", async ({flags,options,axes,edges}) => {
  const result = await run(flags,options), plain = await run([]);
  try {
    expect(result.exitCode,result.stderr).toBe(0);
    const html = new TextDecoder().decode(await readFuseFile(result.fs,"/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker)+marker.length;
    const data = JSON.parse(html.slice(start,html.indexOf("</script>",start)));
    expect(data.axes).toBe(axes);
    expect(data.edgeVertices > 0).toBe(edges);
    const a = await readFuseFile(result.fs,"/model.png"), b = await readFuseFile(plain.fs,"/model.png");
    expect(a.every((value,index)=>value===b[index])).toBe(!axes&&!edges);
    expect(await readFuseFile(result.fs,"/model.off")).toEqual(await readFuseFile(plain.fs,"/model.off"));
  } finally { await result.fs.destroy(); await plain.fs.destroy(); }
});

test("rejects invalid SDK axis selection", () => {
  expect(()=>createOpenScadCommand({axes:"true" as unknown as boolean})).toThrow("axes must be a boolean");
});

test.each([
  { flags:["--view=axes,scales"], options:{}, axes:true, scales:true },
  { flags:[], options:{axes:true,scales:true}, axes:true, scales:true },
  { flags:["--view=axes"], options:{scales:true}, axes:true, scales:false },
  { flags:["--view=none"], options:{axes:true,scales:true}, axes:false, scales:false },
  { flags:["--view=scales"], options:{axes:true}, axes:false, scales:true }
])("shares scale selection across CLI and SDK: $flags $options",async({flags,options,axes,scales})=>{
  const result=await run(flags,options), plain=await run(axes?["--view=axes"]:[]);
  try {
    expect(result.exitCode,result.stderr).toBe(0);
    const html=new TextDecoder().decode(await readFuseFile(result.fs,"/model.html")),marker='<script id="model" type="application/json">',start=html.indexOf(marker)+marker.length;
    const data=JSON.parse(html.slice(start,html.indexOf("</script>",start)));
    expect(data.axes).toBe(axes);expect(data.scales).toBe(scales);
    const a=await readFuseFile(result.fs,"/model.png"),b=await readFuseFile(plain.fs,"/model.png");
    expect(a.every((value,index)=>value===b[index])).toBe(!(axes&&scales));
  }finally{await result.fs.destroy();await plain.fs.destroy()}
});

test("rejects invalid SDK scale selection",()=>{
  expect(()=>createOpenScadCommand({scales:"yes" as unknown as boolean})).toThrow("scales must be a boolean");
});
