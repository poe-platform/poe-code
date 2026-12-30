import {isFatalSandboxError,resumableBudgetErrors,type Budget} from "./budget.js";
import {formatDurationParts} from "./intl-duration-parts.js";
import type {DurationSettings} from "./intl-durationformat.js";
import type {TemporalDurationFields} from "./temporal-duration.js";
import {allocateIntrinsicData,type SandboxCallContext,type SandboxValue} from "./values.js";

export type DurationFormattingState = {phase:string; index:number; result?:SandboxValue};

export function formatDurationValue(settings:DurationSettings, fields:TemporalDurationFields, parts:boolean,
  budget:Budget, context:SandboxCallContext | undefined, state:DurationFormattingState):SandboxValue {
  if(state.phase === "format") {
    while(state.index < 100){budget.visitNode();state.index++;}
    const result=formatDurationParts(settings,fields,settings.separator);
    state.result=parts?result:result.map(part=>part.value).join("");
    state.index=0;state.phase="result";
  }
  try{return allocateIntrinsicData(state.result!,budget);}
  catch(error){
    if(context?.reflectionFrame?.state === state && state.phase === "result" && isFatalSandboxError(error) && error.budget === "stringLength")
      resumableBudgetErrors.add(error);
    throw error;
  }
}
