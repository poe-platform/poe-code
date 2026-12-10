import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";

import { runConvertCli, runCompareCli, runIdentifyCli, runCompositeCli, runMogrifyCli } from "./index.js";

for (const entry of ["convert", "compare", "identify", "identify-verbose", "composite", "mogrify"] as const)
for (const failureMode of ["none", "read", "cancel"] as const)
it(`rejects large unknown images with bounded memory via ${entry}, failure=${failureMode}`, async () => {
    const runner = entry === "compare" ? runCompareCli : entry.startsWith("identify") ? runIdentifyCli : entry === "composite" ? runCompositeCli : entry === "mogrify" ? runMogrifyCli : runConvertCli;
    const args = entry === "compare" || entry === "composite" ? ["input", "input", "out.png"] : entry === "identify-verbose" ? ["-verbose", "input"] : entry === "identify" || entry === "mogrify" ? ["input"] : ["input", "out.png"];
    const expected = await runner(args, new Map([["input", Uint8Array.of(255)]]));
    expect(expected.exitCode).not.toBe(0);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const Native = Uint8Array, size = 1048593, controller = new AbortController(), failure = new Error("late malformed read failure");
    await writeFuseFile(fs, "/input", Native.of(255));
    let opened = 0, closed = 0, maxAllocation = 0, readBytes = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if(key==="open")return async(...args:Parameters<typeof target.open>)=>{opened++;return target.open(...args);};
        if(key==="getattr")return async(...args:Parameters<typeof target.getattr>)=>{const attr=await target.getattr(...args);return attr.type==="file"?{...attr,size:BigInt(size)}:attr;};
        if(key==="read")return async(...args:Parameters<typeof target.read>)=>{const [, ,position,length]=args;readBytes+=length;if(position>=16384n&&failureMode!=="none"){if(failureMode==="cancel")controller.abort(failure);else throw failure;}return new Native(length).fill(255);};
        if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file malformed input forbidden"); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    vi.stubGlobal("Uint8Array", new Proxy(Native, { construct(target, args) {
        const first = args[0], length = typeof first === "number" ? first : first?.byteLength ?? first?.length ?? 0;
        maxAllocation = Math.max(maxAllocation, length); if (length > 65536) throw new Error("whole malformed image allocation");
        return Reflect.construct(target, args);
    } }));
    let actual;
    try {
        const running = runner(args, { filesystem, cwd: "/" }, undefined, controller.signal);
        if (failureMode === "none") actual = await running;
        else await expect(running).rejects.toBe(failure);
    }
    finally { vi.unstubAllGlobals(); }
    if (failureMode === "none") expect(actual).toEqual(expected);
    expect(maxAllocation).toBeLessThanOrEqual(65536);
    // Compare diagnoses both operands, including repeated input paths.
    expect(readBytes).toBeLessThan((entry === "compare" ? 2 : 1) * (size + 16384));
    expect(closed).toBe(opened);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
