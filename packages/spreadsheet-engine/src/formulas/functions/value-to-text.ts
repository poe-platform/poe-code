import { error, rendered } from "../values.js";
import { boundedText, numberArg, scalarArg } from "./common.js";
import type { FunctionImplementation } from "./types.js";

export const valueToText: FunctionImplementation = (args, host) => {
  const format = Math.floor(numberArg(args, 1, host));
  if (format !== 0 && format !== 1) return error("#VALUE!");
  const value = scalarArg(args, 0, host);
  let text: string;
  if (value.kind === "number") {
    // Excel text uses 15 significant digits and plain notation while the
    // unsigned result fits 20 characters, independently of cell formatting.
    const [mantissa, power] = value.value.toExponential(14).split("e");
    const exponent = Number(power), negative = value.value < 0;
    let digits = mantissa!.split(".").join("").split("-").join("");
    while (digits.length > 1 && digits.endsWith("0")) digits = digits.slice(0, -1);
    const length = exponent < 0 ? digits.length - exponent + 1
      : Math.max(exponent + 1, digits.length + (digits.length > exponent + 1 ? 1 : 0));
    if (length > 20) text = digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "")
      + "E" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
    else if (exponent < 0) text = "0." + "0".repeat(-exponent - 1) + digits;
    else text = digits.length <= exponent + 1 ? digits + "0".repeat(exponent + 1 - digits.length)
      : digits.slice(0, exponent + 1) + "." + digits.slice(exponent + 1);
    if (negative) text = "-" + text;
  } else text = rendered(value);
  if (format === 1 && value.kind === "string") {
    let quoted = '"';
    for (const character of text) {
      host.tick();
      quoted += character === '"' ? '""' : character;
      if (quoted.length >= 32767) return error("#VALUE!");
    }
    text = quoted + '"';
  }
  return text.length > 32767 ? error("#VALUE!") : boundedText(text, host);
};
