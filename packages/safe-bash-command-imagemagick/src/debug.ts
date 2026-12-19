const maxDiagnosticBytes = 64 * 1024;
const truncated = "magick: debug output truncated\n";

/** Invocation-local coder diagnostics; never consults host logging configuration. */
export class MagickDebug {
    private enabled = false;
    private format = "%d: %e";
    private bytes = 0;
    private events = 0;
    private full = false;
    text = "";

    configure(option: string, value?: string): void {
        if (option === "+debug") { this.enabled = false; return; }
        if (option === "-debug") {
            if (value?.toLowerCase() !== "none" && value?.toLowerCase() !== "coder") {
                throw new Error("unsupported debug event selection (expected None or Coder)");
            }
            this.enabled = value.toLowerCase() === "coder";
            return;
        }
        if (option === "+log") { this.format = "%d: %e"; return; }
        if (value === undefined || value.length > 1024) throw new Error("invalid log format (maximum 1024 characters)");
        for (let index = 0; index < value.length; index++) {
            if (value[index] === "%" && !["%", "d", "e"].includes(value[++index] ?? "")) {
                throw new Error("unsupported log format escape (expected %d, %e or %%)");
            }
        }
        this.format = value;
    }

    coder(operation: "Read" | "Write", filename: string): void {
        if (!this.enabled || this.full) return;
        if ((filename.length === 5 && filename.toLowerCase() === "null:") || filename.slice(0, 4).toLowerCase() === "mpr:") return;
        // Bound both operand expansion and formatting work, independently of image size.
        const event = `${operation} image '${filename.slice(0, 256)}${filename.length > 256 ? "…" : ""}'`;
        let line = "";
        for (let index = 0; index < this.format.length && line.length < 4096; index++) {
            const character = this.format[index]!;
            const escape = character === "%" ? this.format[++index] : undefined;
            line += (escape === "e" ? event : escape === "d" ? "Coder" : character).slice(0, 4096 - line.length);
        }
        line += "\n";
        const bytes = new TextEncoder().encode(line).length;
        if (++this.events > 512 || this.bytes + bytes > maxDiagnosticBytes - truncated.length) {
            this.text += truncated;
            this.full = true;
            return;
        }
        this.bytes += bytes;
        this.text += line;
    }
}
