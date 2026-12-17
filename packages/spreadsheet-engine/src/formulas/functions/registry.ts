import { calcFunctions } from "./calc.js";
import { excelMathImports } from "../function-export-names.js";
import { regressionFunctions } from "./statistical-regression.js";
import { statisticalTestFunctions, cronbach } from "./statistical-tests.js";
import { randomFunctions, simtable } from "./random.js";
import { timeSeriesFunctions } from "./time-series.js";
import { distributionFunctions } from "./distributions.js";
import { statisticsFunctions, statisticsSpecialForms, subtotalSpecialForm } from "./statistics.js";
import { erlangFunctions } from "./erlang.js";
import { financialFunctions, financialSpecialForms } from "./financial.js";
import { derivativeFunctions } from "./derivatives.js";
import { calendarFunctions } from "./calendars.js";
import { dateFunctions } from "./dates.js";
import { functionDescriptors } from "../function-descriptors.js";
import { error } from "../values.js";
import { evaluateFunctionArguments } from "./arguments.js";
import { logicalFunctions, logicalSpecialForms } from "./logical.js";
import { textFunctions, textSpecialForms } from "./text.js";
import { infoFunctions, infoSpecialForms } from "./info.js";
import { lookupFunctions, lookupSpecialForms } from "./lookup.js";
import { databaseFunctions } from "./database.js";
import { floatingPointFunctions } from "./floating-point.js";
import { engineeringFunctions } from "./engineering.js";
import { mathFunctions, mathSpecialForms } from "./math.js";
import { matrixFunctions } from "./matrix.js";
import { scientificFunctions } from "./scientific.js";
import { complexFunctions, complexSpecialForms } from "./complex.js";
import { conditionalMathFunctions, conditionalMathSpecialForms } from "./conditional-math.js";
import { engineeringExtraFunctions, engineeringExtraSpecialForms } from "./engineering-extra.js";
import { romanFunctions } from "./roman.js";
import { specialNumericFunctions } from "./special-numeric.js";
import { complexScientificFunctions } from "./complex-scientific.js";
import { reducePiFunctions } from "./reduce-pi.js";
import { numberTheoryFunctions, numberTheorySpecialForms } from "./number-theory.js";
import type { FunctionHost, FunctionImplementation, SpecialForm, Value } from "./types.js";

const implementations: Readonly<Record<string, FunctionImplementation>> = { ...regressionFunctions, "EXCEL.LINEST": regressionFunctions.LINEST!, ...statisticalTestFunctions, ...randomFunctions, ...timeSeriesFunctions, ...distributionFunctions, ...statisticsFunctions, ...erlangFunctions, ...financialFunctions, "EXCEL.AMORLINC": financialFunctions.AMORLINC!, ...derivativeFunctions, ...calendarFunctions, ...dateFunctions, "EXCEL.DATE": dateFunctions.DATE!, "EXCEL.EOMONTH": dateFunctions.EOMONTH!, ...logicalFunctions, "EXCEL.IFERROR": logicalFunctions.IFERROR!, ...textFunctions, ...Object.fromEntries(["EXACT", "LEFT", "RIGHT", "MID", "REPLACE", "TEXT"].map(name => ["EXCEL." + name, textFunctions[name]!])), ...infoFunctions, ...lookupFunctions, ...databaseFunctions, ...floatingPointFunctions, ...numberTheoryFunctions, ...engineeringFunctions, ...Object.fromEntries(Object.entries(excelMathImports).map(([name, internal]) => [internal, mathFunctions[name]!])), ...mathFunctions, ...matrixFunctions, ...scientificFunctions, ...complexFunctions, ...conditionalMathFunctions, ...engineeringExtraFunctions, ...romanFunctions, ...specialNumericFunctions, ...complexScientificFunctions, ...reducePiFunctions };
const specials: Readonly<Record<string, SpecialForm>> = { ...statisticsSpecialForms, SUBTOTAL: subtotalSpecialForm.bind(null, false), AGGREGATE: subtotalSpecialForm.bind(null, true), SIMTABLE: simtable, CRONBACH: cronbach, ...financialSpecialForms, ...logicalSpecialForms, ...textSpecialForms, ...infoSpecialForms, ...lookupSpecialForms, ...numberTheorySpecialForms, ...mathSpecialForms, ...complexSpecialForms, ...conditionalMathSpecialForms, ...engineeringExtraSpecialForms };

/** Descriptor checks and argument evaluation are shared by every command/SDK calculation. */
export function callFunction(name: string, nodes: Parameters<SpecialForm>[0], host: FunctionHost): Value | undefined {
  const special = specials[name];
  if (special) return special(nodes, host);
  const optional = host.context?.runtimeFunctions && Object.hasOwn(host.context.runtimeFunctions, name) ? host.context.runtimeFunctions[name] : undefined;
  const calc = host.dialect === "calc" ? calcFunctions[name] : undefined;
  const implementation = calc?.implementation ?? optional?.implementation ?? implementations[name], descriptor = calc ?? optional ?? functionDescriptors[name];
  if (!implementation || !descriptor || descriptor.signature === null) return undefined;
  // Check syntax before numeric coercion makes omissions indistinguishable from blank references.
  if (!optional && (nodes[0]?.kind === "omitted" || nodes[1]?.kind === "omitted")
    && ["EXCEL.EDATE", "EXCEL.EOMONTH", "WORKDAY", "EXCEL.WORKDAY", "WORKDAY.INTL", "NETWORKDAYS", "NETWORKDAYS.INTL"].includes(name)) return error("#N/A");
  return evaluateFunctionArguments(descriptor.signature, nodes, host, implementation, optional?.rest, name.startsWith("EXCEL."));
}
