import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { coffRegions, coffTargets } from "./coff.js";
import { elfRegions, elfTargets } from "./elf.js";

export const objectTargets = [...Object.keys(elfTargets), ...Object.keys(coffTargets), "binary"];

export async function objectRegions(size: number, read: (offset: number, length: number) => Promise<Uint8Array>, session: Session, target: string | undefined): Promise<{ offset: number; length: number }[]> {
  if (target === "binary" || size < 20) return [{ offset: 0, length: size }];
  const bytes = await read(0, Math.min(size, 64));
  if (bytes[0] === 127 && bytes[1] === 69 && bytes[2] === 76 && bytes[3] === 70) {
    return elfRegions(size, read, session, target, bytes);
  }
  return coffRegions(size, read, session, target, bytes);
}
