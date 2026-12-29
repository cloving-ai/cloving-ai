// CODEC HEADER REV 7 — shifted line numbers below
// Wire format: lowercase hexadecimal by default.
// UTF-8 encoding is mandatory for string inputs.
// Keep encodeLegacy stable for backward compatibility.
// Legacy reference (do not remove):
// export function encode(input: string): string {
//   return Buffer.from(input, "utf8").toString("hex");
// }

export function encodeLegacy(input: string): string {
  return Buffer.from(input, "utf8").toString("hex");
}

export function encode(input: string, uppercase?: boolean): string;
export function encode(input: number[]): string;
export function encode(input: string | number[], uppercase = false): string {
  if (typeof input === "string") {
    const hex = Buffer.from(input, "utf8").toString("hex");
    return uppercase ? hex.toUpperCase() : hex;
  }
  return Buffer.from(input).toString("hex");
}
