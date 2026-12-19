import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg n7 setpts.c initializes T_CHANGE from the first input frame and resets
// only that timestamp (and expression registers) after an accepted expr command.
for (const complex of [false, true]) {
  for (const [name, filter] of [
    ["retains the shifted first frame time", "asetpts='eq(T_CHANGE,0.002)'"],
    ["uses seconds with a different time base", "asettb=1/1000,asetpts='eq(T_CHANGE,0.002)'"],
    ["initializes after missing timestamps", "asetpts='if(eq(N,0),NAN,PTS)',asetpts='if(eq(N,0),isnan(T_CHANGE),eq(T_CHANGE,0.003))'"],
    ["resets after an expr command", "asendcmd=c='0.005 asetpts@clock expr eq(T_CHANGE,0.005)',asetpts@clock='eq(T_CHANGE,0.002)'"],
    ["resets even when the expression is identical", "asendcmd=c='0.005 asetpts@clock expr eq(T_CHANGE,if(lt(N,24),0.002,0.005))',asetpts@clock='eq(T_CHANGE,if(lt(N,24),0.002,0.005))'"],
    ["preserves state after rejected commands", "asendcmd=c='0.005 asetpts@clock expr invalid;0.006 asetpts@clock unknown PTS;0.007 asetpts@other expr PTS',asetpts@clock='eq(T_CHANGE,0.002)'"],
    ["preserves start and previous timestamps after updates", "asendcmd=c='0.005 asetpts@clock expr eq(T_CHANGE,0.005)*eq(STARTPTS,16)*eq(STARTT,0.002)*eq(PREV_INPTS,PTS-8)*eq(PREV_OUTPTS,1)',asetpts@clock='lt(N,24)'"],
    ["preserves expression registers after rejected updates", "asendcmd=c='0.005 asetpts@clock expr st(0,99)+invalid',asetpts@clock='eq(st(0,ld(0)+1),N/8+1)*eq(T_CHANGE,0.002)'"],
    ["resets expression registers after updates", "asendcmd=c='0.005 asetpts@clock expr eq(st(0,ld(0)+1),(N-24)/8+1)',asetpts@clock='eq(st(0,ld(0)+1),N/8+1)*lt(N,24)'"],
    ["applies a downstream command to the next frame", "asetpts@clock='PTS+eq(T_CHANGE,if(lt(N,32),0.002,0.006))',asendcmd=c='0.005 asetpts@clock expr PTS+eq(T_CHANGE,if(lt(N,32),0.002,0.006))',asetpts=PTS-N-16"]
  ]) {
    it(`asetpts ${name} (${complex ? "complex" : "simple"})`, async () => {
      const input = Buffer.alloc(160);
      for (let i = 0; i < 80; i++) input.writeInt16LE(100 + 17 * i, i * 2);
      const volume = Volume.fromJSON({ "/in": input });
      const chain = `asetnsamples=n=8:p=0,asetpts=PTS+16,${filter},aselect='eq(pts,1)'`;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          ...(complex ? ["-filter_complex", `[0:a]${chain}[a]`, "-map", "[a]"] : ["-af", chain]),
          "-f", "s16le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
    });
  }
}
