// Bounded content signatures corresponding to file 5.45's c-lang and script rules.
export function sourceFormat(text: string): readonly [string, string] | undefined {
  const lineEnd = text.indexOf("\n");
  if (text.startsWith("#!") && lineEnd >= 0) {
    const words = text.slice(2, lineEnd).trim().replaceAll("\t", " ").split(" ").filter(Boolean);
    const path = words[0] ?? "";
    const name = path.slice(path.lastIndexOf("/") + 1);
    const interpreter = name === "env" ? words[1] ?? "" : name;
    if (["sh", "bash", "ash", "ksh", "zsh", "csh", "tcsh"].includes(interpreter)) return ["shell script", "text/x-shellscript"];
    if (interpreter === "python" || (interpreter.startsWith("python") && interpreter.length > 6
      && "0123456789".includes(interpreter[6]!) && [...interpreter.slice(6)].every(character => "0123456789.".includes(character)))) {
      return ["Python script", "text/x-script.python"];
    }
    for (const [names, description, mime] of [
      [["perl"], "Perl script", "text/x-perl"],
      [["ruby"], "Ruby script", "text/x-ruby"],
      [["node", "nodejs"], "Node.js script", "application/javascript"],
      [["php"], "PHP script", "text/x-php"],
      [["lua"], "Lua script", "text/x-lua"],
      [["awk", "gawk", "nawk", "mawk"], "awk script", "text/x-awk"],
      [["tclsh", "wish"], "Tcl/Tk script", "text/x-tcl"],
    ] as const) {
      if (names.some(name => name === interpreter)) return [description, mime];
    }
  }
  // file 5.45's make rule searches line-start all: targets in the first 100 lines.
  if (text.split("\n", 100).some(line => line.startsWith("all:"))) return ["makefile script", "text/x-makefile"];
  // Keep language heuristics inside libmagic's 8 KiB source search window.
  const prefix = text.slice(0, 8192);
  const lines = prefix.split("\n").map(line => line.trim().replaceAll("\t", " "));
  if (prefix.startsWith("<?php") && " \t\r\n".includes(prefix[5] ?? "\0")) return ["PHP script", "text/x-php"];
  if (lines.some(line => line.startsWith("#import ") && ['"', '<'].includes(line.slice(8).trimStart()[0] ?? ""))) {
    return ["Objective-C source", "text/x-objective-c"];
  }
  if (lines.some(line => line.startsWith("using namespace std;") || line.startsWith("using std::") && line.includes(";")
    || line.startsWith("namespace ") && line.includes("{")
    || line.startsWith("template") && line.slice(8).trimStart().startsWith("<") && line.endsWith(">")
    || ["public:", "private:", "protected:"].some(marker => line.startsWith(marker)))) {
    return ["C++ source", "text/x-c++"];
  }
  const main = prefix.indexOf("main(");
  if (main >= 0) {
    const signature = prefix.slice(main + 5, main + 69);
    if (signature.includes("String")) return ["Java source", "text/x-java"];
    const close = signature.indexOf(")");
    if (close >= 0 && signature.slice(close + 1).trimStart().startsWith("{")) return ["C source", "text/x-c"];
  }
  if (lines.some(line => line.startsWith("#include") && " <\"".includes(line[8] ?? "\0")
    || line.startsWith("#") && line.slice(1).trimStart().startsWith("pragma ")
    || ["extern ", "struct ", "union "].some(marker => line.startsWith(marker)))) return ["C source", "text/x-c"];
  return undefined;
}
