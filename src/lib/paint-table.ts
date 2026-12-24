import { ZIP_SPACE } from "./snapshot";

// Each ZIP indexes one byte. Bits 0-3 hold class + 1, bits 4-5 the sale reliability tier.
export class PaintTable {
  private constructor(private readonly bytes: Uint8Array, readonly metric: string) {}

  static from(buf: ArrayBuffer, metric: string, manifestClasses: number, rampLength: number): PaintTable {
    const prefix = `paint table for ${metric}: `;
    if (buf.byteLength !== ZIP_SPACE) {
      throw new Error(`${prefix}${buf.byteLength} bytes, expected ${ZIP_SPACE}`);
    }
    if (manifestClasses !== rampLength) {
      throw new Error(`${prefix}manifest declares ${manifestClasses} classes, the colour ramp has ${rampLength}`);
    }
    return new PaintTable(new Uint8Array(buf), metric);
  }

  classOf(zip: string): number {
    // Invalid typed array indices read undefined, which masks to the no-data byte.
    return (this.bytes[+zip] & 0x0f) - 1;
  }

  reliabilityOf(zip: string): number {
    const byte = this.bytes[+zip];
    return (byte & 0x0f) === 0 ? -1 : (byte >> 4) & 0x03;
  }

  zips(): string[] {
    const out: string[] = [];
    for (let i = 0; i < ZIP_SPACE; i++) {
      if (this.bytes[i] & 0x0f) out.push(String(i).padStart(5, "0"));
    }
    return out;
  }
}
