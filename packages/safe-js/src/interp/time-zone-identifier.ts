// ICU's icuzones supplements IANA with Java-era aliases and removed links.
// ECMA-402 only accepts identifiers in the IANA database.
const nonIanaZones = new Set([
  "ACT", "AET", "AGT", "ART", "AST", "BET", "BST", "CAT", "CNT", "CST", "CTT", "EAT", "ECT",
  "IET", "IST", "JST", "MIT", "NET", "NST", "PLT", "PNT", "PRT", "PST", "SST", "VST",
  "US/PACIFIC-NEW", "CANADA/EAST-SASKATCHEWAN"
]);

// The backend resolves IANA names; reject its supplemental names first.
export function rejectNonIanaTimeZone(text: string): void {
  const identifier = text.toUpperCase();
  if (nonIanaZones.has(identifier) || identifier.startsWith("SYSTEMV/"))
    throw new RangeError(`Invalid time zone specified: ${text}`);
}
