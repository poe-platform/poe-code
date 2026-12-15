import type { FormulaNode } from "@poe-code/spreadsheet-engine/formulas/ast";

/** Scalar Excel powers expressed using only OpenFormula operations. */
export function odfExcelPower(node: FormulaNode, base: FormulaNode, exponent: FormulaNode): FormulaNode {
  const span = { start: node.start, end: node.end };
  const number = (value: number): FormulaNode => ({ ...span, kind: "literal", value: { kind: "number", value } });
  const binary = (op: string, left: FormulaNode, right: FormulaNode): FormulaNode => ({ ...span, kind: "binary", op, left, right });
  const call = (name: string, ...args: FormulaNode[]): FormulaNode => ({ ...span, kind: "call", name, spelling: name, args });
  const negative = (child: FormulaNode): FormulaNode => ({ ...span, kind: "unary", op: "-", child });
  const numError: FormulaNode = { ...span, kind: "literal", value: { kind: "error", value: "#NUM!" } };
  const zero = number(0), one = number(1), two = number(2), divError = binary("/", one, zero);
  // Arithmetic coercion preserves blank/Boolean/text operands and propagates
  // their errors before domain checks. Retain operator vs function evaluation.
  const a = binary("+", base, zero), b = binary("+", exponent, zero);
  const power = node.kind === "binary"
    ? binary("^", call("ABS", a), b) : call("POWER", call("ABS", a), b);
  const finite = call("IFERROR", power, call("IF", binary("<", b, zero), divError, numError));
  const integer = call("IF", binary("=", call("MOD", b, two), zero), finite, negative(finite));
  // Excel permits exactly reciprocal odd safe integers for negative bases.
  // IFERROR rejects tiny exponents whose reciprocal overflows; the root path
  // deliberately keeps #NUM! on overflow, unlike integer negative powers.
  const root = call("ROUND", binary("/", one, b), zero);
  const oddRoot = call("IFERROR", call("AND",
    binary("<=", call("ABS", root), number(Number.MAX_SAFE_INTEGER)),
    binary("=", call("MOD", root, two), one),
    binary("=", b, binary("/", one, root))), zero);
  const negativeBase = call("IF", binary("=", b, call("TRUNC", b)), integer,
    call("IF", oddRoot, negative(power), numError));
  const result = call("IF", binary("=", a, zero),
    call("IF", binary("=", b, zero), numError, call("IF", binary("<", b, zero), divError, zero)),
    call("IF", binary("<", a, zero), negativeBase, finite));
  return call("IF", call("ISERROR", a), a, call("IF", call("ISERROR", b), b, result));
}
