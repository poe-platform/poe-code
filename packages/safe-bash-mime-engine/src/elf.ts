import type { ClassificationOptions } from "./classify.js";

// Read only tables wholly contained in the supplied sample. ELF offsets are
// untrusted and may exceed JavaScript's exact integer range.
export function elfDescription(bytes: Uint8Array, parameters: ClassificationOptions["parameters"] = {}): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const wide = bytes[4] === 2, little = bytes[5] === 1;
  const abis: Record<number, string> = { 0: "SYSV", 1: "HP-UX", 2: "NetBSD", 3: "GNU/Linux", 6: "Solaris", 7: "AIX", 8: "IRIX", 9: "FreeBSD", 12: "OpenBSD" };
  if (bytes.length < 18) {
    let description = "ELF";
    if ([1, 2].includes(bytes[4]!)) description += ` ${wide ? 64 : 32}-bit`;
    if ([1, 2].includes(bytes[5]!)) description += ` ${little ? "LSB" : "MSB"}`;
    if (bytes.length >= 8) description += ` (${abis[bytes[7]!] ?? `unknown OS ABI ${bytes[7]}`})`;
    return description;
  }
  const type = view.getUint16(16, little);
  const kinds: Record<number, string> = { 0: "no file type", 1: "relocatable", 2: "executable", 3: "shared object", 4: "core file" };
  let description = `ELF ${wide ? 64 : 32}-bit ${little ? "LSB" : "MSB"} ${kinds[type] ?? "processor-specific"}`;
  if (bytes.length < 20) return description;
  const machine = view.getUint16(18, little);
  const machines: Record<number, string> = {
    0: "no machine", 2: "SPARC", 3: "Intel 80386", 8: "MIPS", 20: "PowerPC", 21: "64-bit PowerPC",
    22: "IBM S/390", 40: "ARM", 43: "SPARC V9", 50: "IA-64", 62: "x86-64", 183: "ARM aarch64", 243: "UCB RISC-V",
  };
  description += `, ${machines[machine] ?? `unknown arch 0x${machine.toString(16)}`}`;
  if (bytes.length < 24) return description;
  description += `, version ${view.getUint32(20, little)} (${abis[bytes[7]!] ?? `unknown OS ABI ${bytes[7]}`})`;
  if (bytes.length < (wide ? 64 : 52)) return description;
  const word = (offset: number): number => wide ? Number(view.getBigUint64(offset, little)) : view.getUint32(offset, little);
  const phoff = word(wide ? 32 : 28), shoff = word(wide ? 40 : 32);
  const phsize = view.getUint16(wide ? 54 : 42, little), phnum = view.getUint16(wide ? 56 : 44, little);
  if ((type === 2 || type === 3) && phnum && phnum <= (parameters.elf_phnum ?? Infinity) && phsize >= (wide ? 56 : 32)
    && phoff >= (wide ? 64 : 52) && phoff <= bytes.length - phsize * phnum) {
    let dynamic = false;
    let interpreter = "";
    let interpreterSeen = false;
    for (let index = 0; index < phnum; index++) {
      const offset = phoff + index * phsize;
      const kind = view.getUint32(offset, little);
      if (kind === 2) dynamic = true;
      if (kind === 3 && !interpreterSeen) {
        interpreterSeen = true;
        const start = word(offset + (wide ? 8 : 4)), length = word(offset + (wide ? 32 : 16));
        if (length > 0 && start >= 0 && start <= bytes.length - length) {
          const end = bytes.indexOf(0, start);
          if (end >= start && end < start + length) {
            for (const value of bytes.subarray(start, end)) {
              interpreter += value >= 32 && value < 127 ? String.fromCharCode(value) : `\\${value.toString(8).padStart(3, "0")}`;
            }
          }
        }
      }
    }
    description += `, ${dynamic ? "dynamically" : "statically"} linked`;
    if (interpreter) description += `, interpreter ${interpreter}`;
    if (!shoff) description += ", no section header";
  }
  const shsize = view.getUint16(wide ? 58 : 46, little), shnum = view.getUint16(wide ? 60 : 48, little);
  if (shnum && shnum <= (parameters.elf_shnum ?? Infinity) && shsize >= (wide ? 64 : 40) && shoff >= (wide ? 64 : 52) && shoff <= bytes.length - shsize * shnum) {
    let symbols = false;
    for (let index = 0; index < shnum; index++) {
      if (word(shoff + index * shsize + (wide ? 32 : 20)) > (parameters.elf_shsize ?? Infinity)) continue;
      if (view.getUint32(shoff + index * shsize + 4, little) === 2) { symbols = true; break; }
    }
    description += symbols ? ", not stripped" : ", stripped";
  }
  return description;
}
