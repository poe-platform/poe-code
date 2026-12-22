import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeAudio } from "./index.js";

// Recorded AAC-LC stereo access unit at 44.1 kHz (1024 samples).
const packet = { data: Buffer.from("3ABMYXZjNjEuMy4xMDAAQlWYSf/4AAEba6fsX2zzp5y+fNFXSCSR8SSSSIEAkxBFD+dpNB3vO6ieVrEJeMIY0OCRpkuyg+pY2Vj2aD0qzTf6so46+R+1d49xfe+5dZ610Hj3C7VtuVZTjp2tTsdYbFYZ6NbPrZ9bKVSlU1VKVSlUpVKTSk0ZNGSjJRkokokokokokokokokokokokokokokokokokokokokokokokqNtjGI/h2KsrfEz254hV0gklvlJJJEIB6HW4CQ0EUHJEEREvHzCIKNnTiGKy0tyJTDQEmTGUITzb2vdfiujv0vtXovZ0AfjcVZt2zfs38SYb5bJb6kJCnJCYfC++CCAy7770wQGXfesQQGXfeOA", "base64"), pts: 0, dts: 0, duration: 1024 };
const extra = Uint8Array.of(18, 16);

for (const failure of ["memory", "cancel", "packet", "early return", "complete"]) {
  it(`releases AAC decoder scratch on ${failure}`, () => {
    let current = 17;
    let peak = current;
    let checks = 0;
    const reason = new Error(failure);
    const budget = {
      checkCpu() { if (++checks === 3 && failure === "cancel") throw reason; },
      allocateMemory(bytes: number) {
        current += bytes;
        peak = Math.max(peak, current);
        if (failure === "memory") throw reason;
      },
      releaseMemory(bytes: number) { current -= bytes; },
      getStats() { return { currentMemoryBytes: current }; }
    };
    const frames = decodeAudio("AAC", [failure === "packet" ? { ...packet, data: Uint8Array.of(255) } : packet], extra, budget);
    if (["memory", "cancel", "packet"].includes(failure)) {
      assert.throws(() => [...frames], failure === "packet" ? /AAC/ : error => error === reason);
    } else {
      const frame = frames.next().value!;
      assert.equal(frame.channelData[0]!.length, 1024);
      assert.ok(current > 17);
      if (failure === "early return") frames.return(undefined);
      else assert.equal(frames.next().done, true);
    }
    assert.ok(peak > 17);
    assert.equal(current, 17);
  });
}
