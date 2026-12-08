import {vol} from "memfs";
import {expect,it,beforeEach,vi} from "vitest";
import {FsError} from "../src/contracts/errors.js";
import {RealFileSystem} from "../src/fs/real/index.js";
vi.mock("node:fs/promises",async()=>(await import("memfs")).fs.promises);
vi.mock("node:fs",async()=>{
 const actual=await vi.importActual<typeof import("node:fs")>("node:fs");
 return {...actual,...(await import("memfs")).fs};
});
beforeEach(()=>{vol.reset();vol.mkdirSync("/host/allowed",{recursive:true});vol.mkdirSync("/host/outside");});
for(const timing of ["before-settlement","after-settlement"] as const)it(`trusted Real captures confinement roots ${timing}`,async()=>{
 const fs=new RealFileSystem("/host"),outside=await fs.lstat("/outside"),allowed=await fs.lstat("/allowed"),roots=["/allowed"];
 const pending=fs.confineTrustedExtraction(roots);
 if(timing==="before-settlement")roots[0]="/";
 const view=await pending;roots[0]="/";
 await expect(view.prepareDirectory!("/outside/escaped",{parent:outside,expected:null})).rejects.toMatchObject({code:"EPERM"});
 expect(vol.existsSync("/host/outside/escaped")).toBe(false);
 roots.length=0;await view.prepareDirectory!("/allowed/accepted",{parent:allowed,expected:null});
 expect(vol.statSync("/host/allowed/accepted").isDirectory()).toBe(true);
 expect(view.fuse).toBeUndefined();
});

it("trusted Real captures the commit guard before asynchronous root acquisition",async()=>{
 const fs=new RealFileSystem("/host"),parent=await fs.lstat("/allowed"),denied=new FsError("EPERM",{message:"guard revoked"});
 const options:{commitGuard:()=>true}={commitGuard:()=>{throw denied;}};
 const pending=fs.confineTrustedExtraction(["/allowed"],options);
 options.commitGuard=()=>true;
 const view=await pending;
 await expect(view.prepareDirectory!("/allowed/denied",{parent,expected:null})).rejects.toMatchObject({code:"EPERM"});
 expect(vol.existsSync("/host/allowed/denied")).toBe(false);
});
