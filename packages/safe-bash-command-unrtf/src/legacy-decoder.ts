/** Strict decoder for fixed single-byte and double-byte RTF codepages. */
export class LegacyDecoder {
  private lead: number | undefined;
  constructor(private readonly rows: Readonly<Record<number, string>>) {}

  decode(input = new Uint8Array(0), options: TextDecodeOptions = {}): string {
    let output = '';
    try {
      for (const byte of input) {
        let value: string | undefined;
        if (this.lead !== undefined) {
          value = this.rows[this.lead]?.[byte];
          this.lead = undefined;
        } else {
          value = this.rows[0]?.[byte];
          if ((!value || value === '\ufffd') && byte !== 0 && this.rows[byte]) {
            this.lead = byte;
            continue;
          }
        }
        if (!value || value === '\ufffd') throw new TypeError('Unmapped encoded byte sequence');
        output += value;
      }
      if (!options.stream && this.lead !== undefined) throw new TypeError('Incomplete encoded byte sequence');
      return output;
    } finally {
      if (!options.stream) this.lead = undefined;
    }
  }
}
