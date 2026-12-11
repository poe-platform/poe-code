import {PandocError} from "./errors.js";
import type {AdapterContext} from "./types.js";

/** Authored dimensions are EMUs; RTF display goals are integer twips (635 EMUs). */
export function rtfPictureSize(picture: {width: number; height: number}, width: number | undefined, height: number | undefined, context: AdapterContext): {width: number; height: number} {
  let goalWidth = width === undefined ? picture.width * 15 : width / 635;
  let goalHeight = height === undefined ? picture.height * 15 : height / 635;
  if (width !== undefined && height === undefined) goalHeight = goalWidth * picture.height / picture.width;
  if (height !== undefined && width === undefined) goalWidth = goalHeight * picture.width / picture.height;
  goalWidth = Math.round(goalWidth); goalHeight = Math.round(goalHeight);
  if (![goalWidth, goalHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647))
    throw new PandocError("E_OPTION", context.operation ?? "write", "RTF picture display dimensions require positive 32-bit twips", "rtf");
  return {width: goalWidth, height: goalHeight};
}
