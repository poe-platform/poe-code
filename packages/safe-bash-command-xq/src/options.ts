import { XmlQueryError } from "safe-bash-xml-engine/limits";

export function xqOptions(args: readonly string[]) {
  const jq: string[] = [], files: number[] = [], forceList: string[] = [];
  let itemDepth = 0;
  let xml = false, inPlace = false, root: string | undefined;
  let ended = false, filter = false, positionalArgs = false;
  let information: "help" | "version" | undefined;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (!ended && argument === "--") { ended = true; jq.push(argument); continue; }
    if (!ended && (argument === "--help" || argument === "--version")) {
      information = argument === "--help" ? "help" : "version";
      break;
    }
    if (!ended && argument === "--xml-output") { xml = true; continue; }
    if (!ended && argument === "--in-place") { inPlace = true; continue; }
    if (!ended && (argument === "--xml-root" || argument.startsWith("--xml-root="))) {
      root = argument === "--xml-root" ? args[++index] : argument.slice("--xml-root=".length);
      if (!root) throw new XmlQueryError("--xml-root requires an element name", 2);
      continue;
    }
    if (!ended && (argument === "--xml-force-list" || argument.startsWith("--xml-force-list=")
      || argument === "--xml-item-depth" || argument.startsWith("--xml-item-depth="))) {
      const equals = argument.indexOf("=");
      const option = equals < 0 ? argument : argument.slice(0, equals);
      const value = equals < 0 ? args[++index] : argument.slice(equals + 1);
      if (value === undefined) throw new XmlQueryError(`${option} requires an operand`, 2);
      if (option === "--xml-force-list") forceList.push(value);
      else {
        const digits = value.startsWith("+") ? value.slice(1) : value;
        if (!digits || [...digits].some(character => character < "0" || character > "9") || !Number.isSafeInteger(Number(value)))
          throw new XmlQueryError("--xml-item-depth requires a non-negative integer", 2);
        itemDepth = Number(value);
      }
      continue;
    }
    const first = argument[1] ?? "";
    const positional = (positionalArgs || !filter) && first !== "-"
      && !(first >= "a" && first <= "z") && !(first >= "A" && first <= "Z");
    if (!ended && argument.startsWith("-") && argument !== "-" && !positional) {
      const operands = ["--arg", "--argjson", "--rawfile", "--slurpfile"].includes(argument) ? 2
        : ["-f", "--from-file", "-L", "--indent"].includes(argument) ? 1 : 0;
      if (argument === "-f" || argument === "--from-file") filter = true;
      if (argument === "--args" || argument === "--jsonargs") positionalArgs = true;
      if (operands) {
        jq.push(argument);
        for (let count = 0; count < operands; count++) {
          const value = args[++index];
          if (value === undefined) throw new XmlQueryError(`${argument} requires an operand`, 2);
          jq.push(value);
        }
        continue;
      }
      if (!argument.startsWith("--") && !argument.startsWith("-L")) {
        let remaining = "-";
        for (const flag of argument.slice(1)) {
          if (flag === "x") xml = true;
          else if (flag === "i") inPlace = true;
          else if (flag === "h" || flag === "V") { information = flag === "h" ? "help" : "version"; break; }
          else remaining += flag;
        }
        if (information) break;
        if (remaining !== "-") jq.push(remaining);
      } else jq.push(argument);
      continue;
    }
    if (!filter) filter = true;
    else if (!positionalArgs) files.push(jq.length);
    jq.push(argument);
  }
  if (!information && inPlace && !xml) throw new XmlQueryError("-i/--in-place requires -x/--xml-output", 2);
  if (!information && inPlace && (!files.length || files.some(index => jq[index] === "-"))) {
    throw new XmlQueryError("-i/--in-place requires filename arguments, not standard input", 2);
  }
  if (xml) {
    jq.unshift("-M");
    for (let index = 0; index < files.length; index++) files[index]!++;
  }
  return { jq, files, xml, inPlace, root, information, forceList, itemDepth };
}
