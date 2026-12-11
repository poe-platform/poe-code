/** Excel TEXT General has an eleven-character numeric budget, excluding the sign. */
export function excelTextGeneralNumber(value: number): string {
  if (value === 0) return "0";
  const magnitude = Math.abs(value), sign = value < 0 ? "-" : "";
  const exponent = Number(magnitude.toExponential().split("e")[1]);
  let text: string;
  if (exponent >= -4 && exponent < 0) {
    text = magnitude.toPrecision(10 + exponent);
  } else if (exponent === 10) {
    text = magnitude.toFixed(0);
  } else {
    text = trimDecimal(magnitude.toFixed(12));
    if (text.length > 11 || text === "0") {
      text = magnitude.toPrecision(10);
      if (Math.abs(exponent) > 9 || text.length > 11) text = magnitude.toExponential(5);
    }
  }
  const [coefficient, power] = text.split("e");
  return sign + trimDecimal(coefficient!) + (power === undefined ? ""
    : `E${power[0]}${power.slice(1).padStart(2, "0")}`);
}

function trimDecimal(text: string): string {
  if (text.includes(".")) {
    while (text.endsWith("0")) text = text.slice(0, -1);
    if (text.endsWith(".")) text = text.slice(0, -1);
  }
  return text;
}
