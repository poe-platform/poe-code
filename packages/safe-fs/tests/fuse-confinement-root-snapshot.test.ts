import {expect,it,onTestFinished} from "vitest";
import {MemoryFileSystem} from "../src/fs/memory/index.js";
import {OverlayFileSystem} from "../src/fs/overlay/index.js";
for(const kind of ["memory","overlay"] as const)for(const timing of ["before-settlement","after-settlement"] as const)it(`${kind} captures confinement roots ${timing}`,async()=>{
 const upper=new MemoryFileSystem(),lower=new MemoryFileSystem();
 onTestFinished(async()=>{await upper.fuse!.destroy();await lower.fuse!.destroy();});
 const fs=kind==="memory"?upper:new OverlayFileSystem({upper,lower});
 await fs.mkdir("/allowed");await fs.mkdir("/outside");
 const roots=["/allowed"],pending=fs.confineExtraction(roots);
 if(timing==="before-settlement")roots[0]="/";
 const view=await pending;roots[0]="/";
 await expect(async()=>view.mkdir("/outside/escaped")).rejects.toMatchObject({code:"EPERM"});
 await expect(fs.stat("/outside/escaped")).rejects.toMatchObject({code:"ENOENT"});
 roots.length=0;
 await view.mkdir("/allowed/accepted");expect((await fs.stat("/allowed/accepted")).type).toBe("directory");
 expect(view.fuse).toBeUndefined();
});
