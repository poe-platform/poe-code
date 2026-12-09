import {describe,it,expect,vi} from "vitest";
import {createMemFs} from '../../config-extends/testing/filesystem.js';
import {symlinkFusePath} from '@poe-code/safe-fs/runtime-core';
import * as own from "../dist/runtime.js";
import * as reference from "../../poe-code-config/dist/runtime.js";

for(const [name,api] of [["native companion",own],["reference",reference]] as const)describe(name,()=>{
  it("returns promises for host resolution and invalid config",async()=>{
    const host=api.resolveRuntime({cwd:"/repo",config:{runtime:api.parseRuntime(undefined)}});
    expect(host).toBeInstanceOf(Promise);expect(await host).toMatchObject({runner:"host"});
    await expect(api.resolveRuntime({cwd:"/repo",config:{}} as never)).rejects.toThrow("runtime config is required");
  });
  it("uses injected asynchronous filesystem methods and rejects symlink escapes",async()=>{
    const fs=await createMemFs({"/repo/.poe-code/Dockerfile":"FROM scratch","/outside/Dockerfile":"FROM scratch"});
    const lookup=vi.spyOn(fs,'lookup');
    const config={runtime:api.parseRuntime({type:"docker"})};
    expect(await api.resolveRuntime({cwd:"/repo",config,fs})).toMatchObject({dockerfilePath:"/repo/.poe-code/Dockerfile",buildContext:"/repo"});
    expect(lookup).toHaveBeenCalled();
    await symlinkFusePath(fs,"/outside","/repo/escape");
    await expect(api.resolveRuntime({cwd:"/repo",config:{runtime:api.parseRuntime({type:"docker",dockerfile:"escape/Dockerfile"})},fs})).rejects.toThrow("runtime.dockerfile must remain inside runtime cwd /repo");
  });
  it("maps only missing path errors and preserves other filesystem failures",async()=>{
    for(const code of ["ENOENT","ENOTDIR","EIO"]){
      const failure=Object.assign(new Error("filesystem failure"),{code});
      const fs=await createMemFs({'/repo/.poe-code/Dockerfile':'FROM scratch'});
      const lookup=fs.lookup.bind(fs);
      fs.lookup=async(parent,name,options)=>{if(new TextDecoder().decode(name)==='Dockerfile')throw failure;return lookup(parent,name,options);};
      const pending=api.resolveRuntime({cwd:"/repo",config:{runtime:api.parseRuntime({type:"docker"})},fs});
      if(code==="EIO")await expect(pending).rejects.toBe(failure);else await expect(pending).rejects.toThrow("Docker runtime requires image or a Dockerfile at /repo/.poe-code/Dockerfile");
    }
  });
  it("resolves relative runtime roots from the portable filesystem root",async()=>{
    const fs=await createMemFs({'/repo/.poe-code/Dockerfile':'FROM scratch'});
    expect(await api.resolveRuntime({cwd:"repo",config:{runtime:api.parseRuntime({type:"docker"})},fs})).toMatchObject({dockerfilePath:"/repo/.poe-code/Dockerfile",buildContext:"/repo"});
  });
});
