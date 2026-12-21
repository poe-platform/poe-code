import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for one textured gray frame.
test("bundled sab retains native prefilter rounding", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eNpF1edSIkEYheFb03VNqIhEyWFIojDkNOQoURAwrbq3ut3D687/U/V0VZ+vzsHpkenk1/nxld1yabt2Wj1hvzvkuw0mMql4+i72UMxWCvVyvtZtDjqNfnskoodnvw9ORdTsuLmyi6g3EvCERTQZvU9kRLSUqxazItprDbtNEdWBG4AAwD1AFWAIcAJgAwgBpAHqAA2AMwAHQAQgCpADaAGYAC4B3ABxgAJAB+AQwAzgBUgClAB6AEcAFgA/QAqgAjAAMJ1cnR9fnl27bB6n1e24iYYSSjAeCeTSd9mHgnrfqpebtVKjOhv3p6PeZCiiF6dm04mI3tq9LpuIxsL+aEhE85lULi2iba3Sqoto93EwG5sBvAB+gBRABWAAcAxgBQgCPADUAEYApwB2gDBABkADeAQ4B3ACKABZgCbAFOAC4BYgBpAHaAN0Aa4APAAJgDuAMkAfQC/NhdXs5KOUVDwiP0r8qVrOZ0r7Vmq96WgxWc0fn0TUJJsgoq6Ax+nft1JJiajeBBFt1UUTRHQ2Xor3AHgAEgBFAGqvLQGuAXwA1F4pA/QBVgDU/iIAcA9QBagDjAFsACGACIAK0ACYAJgAXABRgBxAC2AGcAngBogDFAA6AAsAeSXyo0I+RZ5hTP5pUpV3rn9UcSyvRHzUdjXfPM2el/JPLS5553oTfKo8Q9EEEdXkbeml6Yz7IrpbL7YrF0AUIAdQAOgALADcAF6AJEAJoAfwBGAB8AOkACoAA4A1gBUgCPAAUAOg9p0NgB0gDEDtkxrAI8AOgNpbFIAsQBOgDTAH8LsdPnlbemnCSXnn+kfVOvJKei3xp8O5uK3Nx8vz+279Zt/X3i2iIdkEEU0X5Z3rrax15BnKJojodvW6+XACKABZgCbAFOAV4BYgBpAHoPa1OcA7gAeA2oeLAF2AJcAKwAdwB1AGqAIMAZ4BAgAhgDRAHWAMsAVwAEQAVIAGwATgBWDfyv1+qsZ+aj/7Se2nX++7z7e/f16ZN8XYT83YT9EEEV3L2xLR74+Xr3dqv99P1djPMcAE4AXgZz9VYz81Yz/1u9KBNwA3QBzg/34CLAA+AP7vp2rsp2bsp35XEvgE8AOwn6qxn3tgDfANEASg9vEawAhgA7AD+AfWsuun", "base64"));
  const expected = inflateSync(Buffer.from("eNo9lmlvqlwUhf/bTW1tOmicwxhFCGNQIIIaQQhOcUzV3rT6Y9+1D953hfpprfXsQ3LY/fNcen5+Kj1/NqqVWq1W50VRkES+q5umbui6HfijYIQnm2dpkqbZE/lLTy+Veq0KNQRBhHjJMEwDskZBAP/Iy+dpSs9TqVSC/xnd1WqtWhcBEAGwdNPQDUOPfAqEXoZuCjxhFgLUq0VAZgCJMxnA1ELWHwZxCs3naZkBnv/UCn9FEplfQD0DBBRAgvwAZOUSAV5KdFgKCI+AxgC65Yc4wSiIUE2ABLNQf+mDASp1nvkFGdXMTy8HitIiED+/vJC9TO+yXq80RFFGvdA1TJJhRKMwxHkDdtg8i19f38rl8utHowm1mnWl1+vJPUV2bdt2XMeajMeTKBqHq+WCntUbRJk23K1WuwE/PfLAdRwXCieTyRSZxXoJrdb/+1vM3+wq8Hd7PWfgOJQIJ2P4o2m+Xi4QYH4KNB8BGe39XrdvM4AzRDUUTdDNAK/wvr2W3xvM3+ygmgAKqgkwwPwATKI1jb9cLsqvBCi/oRqBZluhAAADFnCdKQNMcd4CUH4AOtSOp98jgPLPb88KwHhB/sVy9QH/+/v7K/kJoJJbUfqWOxgg40SYBX6cd7WiF1qtfJIqbYEXeKhvqKqqa9rA9zx/OAhm82SWJLNsu9nsdtvtpopApVKpduAWeE5UDZh1zSK7Hwz9JJknULbbbHcIbOCF/7PG8YVf0+HXNAN+zw/8YRrPkzhJ4sNmu0Vi/VkhwGdVKAIdgwV0LaB+PxigPQVjtmf23b7yAEjML3T0wq8GBcBDPQNsKbDd7asVAlQ/RJ4CIq8WAc17AKYMEKeb/Y4BPh8ATiwGUnRIU40hA3gjVAMwS7f0dqCPKgvUONxxQeAlmHFTVBPdPgBhModwgsNuv6dMrd5oNBvVliR3JUgxLci29HE0xlWJRossy/JFnp4Ox9MBf3X4cVdqPbnblZFxyG475hiXJArHo+UizxfQ/gQdj6f2w9/957cp4Fgj8uMnX+Y5Jfan4+nrRH4KtBpSEZAtBOgqBgBMotEkY4B8hWoCHDA8A4hdSJZ6JgNYbhgywBjVBFhifgLs680GAPU2qgGQuqgGwHJoFgIsWWCRnxnga19ngHqL2QFwMA29oAkDjP/5M/gp8dXE7BinoWB4+pS4lu2i3pzi5dBNSemWo/9wwWFP5zPXaXNtSFX7JNUeQu5gOEmmkxm03KzXm9Vye/6+ni+Xy1+uw3Fcp9NRNARUVXO84dAbuv40iWezeJaSfbNZba7X7+sFPx3mb/PM3+/rgwHze7M4pvpks0Jgu1n9vQBwvV7aHUq0OVSrfbWvDV3M4w/dBIEpADvWv11+X69/CdBmAK6t9ekEat9nAM+NGSCebjEQAOszDXS+fgsdAvAtlBNA8R+AacwAszUCBPgqAN88RwC+o+CzQIABPgp0gnEMTafJigHWu/OFAS48vR2e53oaPiOqormBN/C8YUBnTZLpHJ8RekX7y/Ubul5EWSr2g077QcP+ZBtuzLZJlsbHw+Gw3x9295+fn9vtdpUkFpBNWiiWpUdhGNI+zMme5XP4j4f9cXe//f7CfxNxqWjh2lhX5A9HD39GgTzdkR8/v/df6HaXGEASbJMGss0gZAtrhF2V0lXcAnA67E4/99sPAejSEsCwTQbwQxoI+5MB0gVmJ8ARXgL80q6VJexPBjAc+mcBgBDVAKQ5zUKAOwI/8GPZAiDINAsANi1PAuSYhl7QiQGOzE/9gsAGEizDIoAVoX8Uhd6i8CdfewIcd+i+//7c7v8BeVTrgw==", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "48x48", "-framerate", "4", "-i", "/in", "-vf", "sab",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 48 * 48);
  assert.equal(Buffer.compare(output, expected), 0);
});
