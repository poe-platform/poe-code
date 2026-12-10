import *as own from'../dist/index.js';import *as sdk from'@poe-code/process-runner';type Subset=Pick<typeof sdk,keyof typeof own>;const original:Subset=own;const native:typeof own=sdk;void[original,native];
import *as nativeTesting from'@poe-code/process-runner-rust/testing';import *as originalTesting from'@poe-code/process-runner/testing';const forwardTesting:typeof originalTesting=nativeTesting;const reverseTesting:typeof nativeTesting=originalTesting;

const allForward:typeof sdk=own;const allReverse:typeof own=sdk;void[allForward,allReverse];

void [forwardTesting, reverseTesting];
