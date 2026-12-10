import { createMemoryFuseFileSystem, writeFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { legacyHeifFixture } from "@poe-code/image-ast/legacy-heif-fixture";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runIdentifyCli, createIdentifyCommand, createMagickCommand } from "./index.js";
for (const format of ["png", "jpeg", "webp", "tiff", "gif", "bmp", "ppm", "heif", "pdf"] as const)
    for (const verbose of [false, true])
        it(`inspects ${format}, verbose=${verbose} through retained caller input`, async () => {
            const bytes = format === "heif" ? legacyHeifFixture(decodeImage(undefined, { create: { width: 17, height: 11, channels: 4, background: "red" } }), { format }) : await sharp({ create: { width: 17, height: 11, channels: 4, background: "red" } }).toFormat(format).toBuffer(), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/input", bytes);
            const filesystem = new Proxy(fs, { get(target, key) { if (key === "readFile" || key === "writeFile")
                    return () => { throw new Error("whole-file identify I/O forbidden"); }; const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value; } });
            const args = [...(verbose ? ["-verbose"] : []), "input"];
            let expected = await runIdentifyCli(args, new Map([["input", bytes]]));
            if (verbose) {
                const stat = await statFusePath(fs, "/input");
                const dates = ["  Properties:",
                    `    date:create: ${new Date(Number(stat.ctimeNs! / 1000000n)).toISOString().slice(0, 19)}+00:00`,
                    `    date:modify: ${new Date(Number(stat.mtimeNs! / 1000000n)).toISOString().slice(0, 19)}+00:00`, ""].join("\n");
                expected = { ...expected, stdout: expected.stdout.replace("  Properties:\n", dates) };
                if (format === "pdf") expect(expected.stdout).not.toContain("png:IHDR");
            }
            expect(await runIdentifyCli(args, { filesystem, cwd: "/" })).toEqual(expected);
            expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
        });
for (const magick of [false, true])
    it(`routes the ${magick ? "magick identify" : "identify"} command through retained input`, async () => {
        const bytes = await sharp({ create: { width: 17, height: 11, channels: 4, background: "red" } }).png().toBuffer(), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input", bytes);
        const filesystem = new Proxy(fs, { get(target, key) { if (key === "readFile")
                return () => { throw new Error("whole-file identify I/O forbidden"); }; const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value; } });
        const command = magick ? createMagickCommand() : createIdentifyCommand(), args = createCommandArguments([...(magick ? ["identify"] : []), "input"]);
        let stdout = "", stderr = "";
        const result = await command.execute({ command: command.name, args: args.args, argumentValues: args, cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal, stdin: (async function* () { })(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        expect({ ...result, stdout, stderr }).toEqual(await runIdentifyCli(["input"], new Map([["input", bytes]])));
    });
it("retains chunked stdin once for repeated identify operands and cleans backing", async () => {
    const bytes = await sharp({ create: { width: 1025, height: 513, channels: 4, background: "red" } }).toFormat("bmp").toBuffer(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let opened = 0, closed = 0, charged = 0, pulls = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
            if (key === "readFile" || key === "writeFile")
                return () => { throw new Error("whole-file identify I/O forbidden"); };
            if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{opened++;return target.createAnonymous!(...args);};
            if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
    const stdin = (async function* () { for (let offset = 0; offset < bytes.length; offset += 16384) {
        pulls++;
        yield bytes.subarray(offset, offset + 16384);
    } })();
    expect(await runIdentifyCli(["-", "-"], { filesystem, cwd: "/", stdin, inputBudget: { check(size) { charged = size; } } })).toEqual(await runIdentifyCli(["-", "-"], new Map(), bytes));
    expect(charged).toBe(bytes.length);
    expect(pulls).toBe(Math.ceil(bytes.length / 16384));
    expect(opened).toBeGreaterThan(0);
    expect(closed).toBe(opened);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
it("rejects identify input budgets before the first retained read", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input", new Uint8Array(100));
    let reads = 0, closed = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
            if(key==="read")return async()=>{reads++;throw new Error("read before admission");};
            if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
    const args = createCommandArguments(["input"]);
    await expect(createIdentifyCommand({ limits: { maxInputBytes: 99 } }).execute({ command: "identify", args: args.args, cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal, stdin: (async function* () { })(), stdout: { async write() { } }, stderr: { async write() { } } })).rejects.toThrow("input byte limit");
    expect(reads).toBe(0);
    expect(closed).toBe(1);
});
for (const format of ["%m %wx%h %[opaque]", "%[fx:mean] %[standard-deviation]", "%[hex:p{0,0}] %[pixel:p{0,0}]", "%% %f %b"])
    it(`preserves custom formatting ${format}`, async () => {
        const bytes = await sharp({ create: { width: 3, height: 2, channels: 4, background: "red" } }).png().toBuffer(), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input", bytes);
        const args = ["-format", format, "png:input[0]"];
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(await runIdentifyCli(args, new Map([["input", bytes]])));
    });
for (const bytes of [new Uint8Array(), new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0]), new TextEncoder().encode("not an image")])
    it(`preserves malformed diagnostics for ${bytes.length} bytes`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input", bytes);
        expect(await runIdentifyCli(["input", "missing"], { filesystem: fs, cwd: "/" })).toEqual(await runIdentifyCli(["input", "missing"], new Map([["input", bytes]])));
    });
it("preserves retained read failures and closes the source", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input", new Uint8Array(100));
    const failure = { reason: "remote read failed" };
    let closed = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
            if(key==="read")return async()=>{throw failure;};
            if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
    await expect(runIdentifyCli(["input"], { filesystem, cwd: "/" })).rejects.toBe(failure);
    expect(closed).toBe(1);
});
it("cancels retained stdin and removes scratch before rejecting", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const controller = new AbortController(), failure = new Error("stop stdin");
    let returned = false;
    const stdin = (async function* () { try {
        for (let i = 0; i < 100; i++) {
            if (i === 80)
                controller.abort(failure);
            yield new Uint8Array(16384);
        }
    }
    finally {
        returned = true;
    } })();
    await expect(runIdentifyCli(["-"], { filesystem: fs, cwd: "/", stdin }, undefined, controller.signal)).rejects.toBe(failure);
    expect(returned).toBe(true);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("decodes verbose statistics from retained multi-page stdin reads",async()=>{
 const bytes=await sharp({create:{width:601,height:601,channels:4,background:"red"}}).bmp().toBuffer(),fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const stdin=(async function*(){for(let position=0;position<bytes.length;position+=16384)yield bytes.subarray(position,position+16384);})();
 expect(await runIdentifyCli(["-verbose","-"],{filesystem:fs,cwd:"/",stdin})).toEqual(await runIdentifyCli(["-verbose","-"],new Map(),bytes));
 expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

for(const format of ["png","jpeg","webp","tiff","gif","bmp","ppm","heif","pdf"] as const)it(`formats retained ${format} metadata without decoding pixels`,async()=>{
 const bytes=format === "heif" ? legacyHeifFixture(decodeImage(undefined, {create:{width:17,height:11,channels:4,background:"red"}}), { format }) : await sharp({create:{width:17,height:11,channels:4,background:"red"}}).toFormat(format).toBuffer(),fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await writeFuseFile(fs, "/input", bytes);
 const args=["-format","%m %wx%h %b %n %[channels] %[compression] %[unknown] %%", "input"];
 expect(await runIdentifyCli(args,{filesystem:fs,cwd:"/"})).toEqual(await runIdentifyCli(args,new Map([["input",bytes]])));
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});

for(const format of ["png","jpeg","webp","tiff","gif","bmp","ppm","heif","pdf"] as const)it(`formats ${format} pixel properties with legacy parity`,async()=>{
 const bytes=format === "heif" ? legacyHeifFixture(decodeImage(undefined, {create:{width:17,height:11,channels:4,background:{r:71,g:33,b:91,alpha:0.5}}}), { format }) : await sharp({create:{width:17,height:11,channels:4,background:{r:71,g:33,b:91,alpha:0.5}}}).toFormat(format).toBuffer(),fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await writeFuseFile(fs, "/input", bytes);
 const args=["-format","%[mean] %[min] %[max] %[standard-deviation] %[opaque] %[type] %[bit-depth]", "input"];
 expect(await runIdentifyCli(args,{filesystem:fs,cwd:"/"})).toEqual(await runIdentifyCli(args,new Map([["input",bytes]])));
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});

it("preserves custom expression assignments, branches, coordinates and channels",async()=>{
 const data=Uint8Array.from({length:17*11*4},(_,i)=>(i*71+17)%256),bytes=await sharp(data,{raw:{width:17,height:11,channels:4}}).png().toBuffer(),fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await writeFuseFile(fs, "/input", bytes);
 const expressions=["r", "g", "b", "a", "intensity", "hue", "saturation", "lightness", "p{-20,999}.r", "p{16,10}.g", "p{p{1,1}.r*17,p{2,3}.g*11}", "p{0/0,0}", "u[9].p{5,6}.a", "u[-1].w+h", "x=p{2,3}.r;x>0.3?p{4,5}.g:p{9,1}.b", "x=p{2,3}.r;x=x+p{4,5}.g;x/2", "sin(pi/2)*p{3,4}.r", "min(r,g,b)", "0?p{1,1}:p{2,2}"];
 for(const prefix of ["fx","pixel","hex"]){
  const args=["-format",expressions.map(expression=>`%[${prefix}:${expression}]`).join("|"),"input"];
  expect(await runIdentifyCli(args,{filesystem:fs,cwd:"/"})).toEqual(await runIdentifyCli(args,new Map([["input",bytes]])));
 }
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
