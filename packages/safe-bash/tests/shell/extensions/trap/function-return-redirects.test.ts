import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior: explicit return retains body redirects, fallthrough restores them.
for (const [name, source, stdout, files] of [
  ["explicit return retains stdout", "f(){ trap 'echo END' RETURN; echo DATA; return 0; } > /report; f; echo status=$?", "status=0\n", { "/report": "DATA\nEND\n" }],
  ["explicit return retains a body-only fd", "f(){ trap 'echo END >&3' RETURN; echo DATA >&3; return 0; } 3> /report; f; echo status=$?", "status=0\n", { "/report": "DATA\nEND\n" }],
  ["explicit return retains fd 3 and restores the caller", "exec 3> /caller; f(){ trap 'echo END >&3' RETURN; echo DATA >&3; return 0; } 3> /report; f; echo status=$?; echo CALLER >&3", "status=0\n", { "/report": "DATA\nEND\n", "/caller": "CALLER\n" }],
  ["fallthrough restores stdout before RETURN", "f(){ trap 'echo END' RETURN; echo DATA; } > /report; f; echo status=$?", "END\nstatus=0\n", { "/report": "DATA\n" }],
  ["call redirect retains output and failure status", "f(){ trap 'echo END' RETURN; echo DATA; return 7; }; f > /report; echo status=$?", "status=7\n", { "/report": "DATA\nEND\n" }],
  ["body redirect retains failure status", "f(){ trap 'echo END' RETURN; echo DATA; return 7; } > /report; f; echo status=$?", "status=7\n", { "/report": "DATA\nEND\n" }],
  ["body redirect overrides call redirect", "f(){ trap 'echo END' RETURN; echo DATA; return 0; } > /report; f > /caller; echo status=$?", "status=0\n", { "/report": "DATA\nEND\n", "/caller": "" }],
  ["RETURN handler can replace return status", "f(){ trap 'trap - RETURN; echo END; return 8' RETURN; echo DATA; return 7; } > /report; f; echo status=$?", "status=8\n", { "/report": "DATA\nEND\n" }],
  ["nested function returns restore each body redirect", "f(){ trap 'echo END' RETURN; g(){ echo INNER; return 0; } > /inner; g; echo DATA; return 0; } > /report; f; echo status=$?", "status=0\n", { "/report": "DATA\nEND\n", "/inner": "INNER\n" }],
] as const) {
  test(name, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    for (const [path, contents] of Object.entries(files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), contents, path);
    }
  });
}
