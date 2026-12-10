import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";


for (const operation of ["metadata", "stats", "file", "stream", "composite", "join"] as const)
for (const failureMode of ["none", "read", "cancel", "close"] as const)
it(`rejects unknown file resources without buffering: ${operation}/${failureMode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const size = 1048593, controller = new AbortController(), failure = new Error("unknown source " + failureMode);
    await writeFuseFile(fs, "/input", Uint8Array.of(0)); await writeFuseFile(fs, "/output.png", Uint8Array.of(7));
    await writeFuseFile(fs, "/base", await sharp({ create: { width: 7, height: 9, channels: 4, background: "red" } }).png().toBuffer());
    let opened = 0, closed = 0, readBytes = 0;
    const native=fs,input=await native.lookup(native.root,new TextEncoder().encode("input"));
    const filesystem = new Proxy(fs, { get(target, key) {
        if(key==="open")return async(...args:Parameters<typeof target.open>)=>{if(args[0]===input.ino)opened++;return target.open(...args);};
        if(key==="getattr")return async(...args:Parameters<typeof target.getattr>)=>{const attr=await target.getattr(...args);return args[0]===input.ino?{...attr,size:BigInt(size)}:attr;};
        if(key==="read")return async(...args:Parameters<typeof target.read>)=>{
            if(args[0]!==input.ino)return target.read(...args);
            const [, ,position,length]=args;expect(length).toBeLessThanOrEqual(16384);readBytes+=length;
            if(position>=16384n){if(failureMode==="read")throw failure;if(failureMode==="cancel")controller.abort(failure);}
            return new Uint8Array(length).fill(0x7e);
        };
        if(key==="release")return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);if(args[0]===input.ino){closed++;if(failureMode==="close")throw failure;}};
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file image fallback forbidden"); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const image = sharp(operation === "composite" || operation === "join" ? "/base" : "/input", { filesystem, signal: controller.signal }).png();
    const run = async () => {
        if (operation === "metadata") return image.metadata();
        if (operation === "stats") return image.stats();
        if (operation === "stream") { const reader = image.readable.getReader(); try { return await reader.read(); } finally { reader.releaseLock(); } }
        if (operation === "composite") image.composite([{ input: "/input" }]);
        if (operation === "join") image.joinChannel("/input");
        return image.toFile("/output.png");
    };
    if (failureMode === "none") await expect(run()).rejects.toThrow("Input buffer contains unsupported image format");
    else await expect(run()).rejects.toBe(failure);
    await image.dispose();
    await native.forget(input.ino,1);
    expect(closed).toBe(opened); expect(opened).toBeGreaterThan(0);
    expect(readBytes).toBeLessThan(size + 16384);
    expect(await readFuseFile(fs, "/output.png")).toEqual(Uint8Array.of(7));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["base", "input", "output.png"]);
});
