import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

// Recorded from upstream SoX 14.4.2 (WASM), mono PCM32 at 11025 Hz:
// sox -D in.wav -b 32 out.wav overdrive 20 0
// The long positive section lets DC-rejection history decay before the negative step.
it.each([
  {
    positiveFrames: 65,
    samples: [
      1879048192, 1873679483, 1868337617, 1863022461, 1857733881, 1852471743,
      1847235916, 1842026268, 1836842669, 1831684987, 1826553094, 1821446861,
      1816366158, 1811310859, 1806280837, 1801275964, 1796296116, 1791341168,
      1786410994, 1781505471, 1776624475, 1771767885, 1766935577, 1762127431,
      1757343326, 1752583141, 1747846757, 1743134055, 1738444917, 1733779224,
      1729136860, 1724517707, 1719921650, 1715348574, 1710798363, 1706270903,
      1701766080, 1697283782, 1692823895, 1688386307, 1683970907, 1679577585,
      1675206229, 1670856729, 1666528977, 1662222864, 1657938282, 1653675122,
      1649433279, 1645212644, 1641013113, 1636834579, 1632676938, 1628540085,
      1624423916, 1620328329, 1616253219, 1612198485, 1608164024, 1604149736,
      1600155519, 1596181273, 1592226899, 1588292296, 1584377366, -2147483648
    ]
  },
  { positiveFrames: 1, samples: [1879048192, -1884416901] }
])("saturates silently after $positiveFrames positive frames", async ({ positiveFrames, samples }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 11025,
    channels: [Float64Array.from([...Array<number>(positiveFrames).fill(1610612736), -1610612736],
      sample => sample / 2 ** 31)]
  }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: ["-D", "in.wav", "-b", "32", "out.wav", "overdrive", "20", "0"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode).toBe(0);
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(11025);
  expect(pcm.channels).toHaveLength(1);
  expect(Array.from(pcm.channels[0]!, sample => sample * 2 ** 31)).toEqual(samples);
  expect(Buffer.concat(stdout).toString()).toBe("");
  expect(Buffer.concat(stderr).toString()).toBe("");
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
});
