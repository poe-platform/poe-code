import { Budget } from "./internal.js";

export async function parseNumber(input: string, budget: Budget): Promise<bigint | "invalid" | "large"> {
  let start = 0;
  while (input[start] === " ") { budget.charge(); start++; { const cp = budget.checkpointWork(); if (cp) await cp; } }
  if (input[start] === "+") start++;
  if (start === input.length) return "invalid";
  const maximum = budget.limits.maxValue === Infinity ? undefined : BigInt(budget.limits.maxValue);
  let result = 0n, large = false;
  for (let offset = start; offset < input.length; offset++) {
    budget.charge();
    const digit = input.charCodeAt(offset) - 48;
    if (digit < 0 || digit > 9) return "invalid";
    if (!large) {
      result = result * 10n + BigInt(digit);
      if (maximum !== undefined && result > maximum) large = true;
    }
    { const cp = budget.checkpointWork(); if (cp) await cp; }
  }
  return large ? "large" : result;
}

async function modularPower(base: bigint, exponent: bigint, value: bigint, budget: Budget): Promise<bigint> {
  let result = 1n;
  while (exponent > 0n) {
    budget.charge();
    if (exponent % 2n) result = result * base % value;
    base = base * base % value;
    exponent /= 2n;
    const checkpoint = budget.checkpointWork();
    if (checkpoint) await checkpoint;
  }
  return result;
}

async function gcd(left: bigint, right: bigint, budget: Budget): Promise<bigint> {
  while (right !== 0n) {
    budget.charge();
    [left, right] = [right, left % right];
    const checkpoint = budget.checkpointWork();
    if (checkpoint) await checkpoint;
  }
  return left;
}

async function isPrime(value: bigint, budget: Budget): Promise<boolean> {
  if (value % 2n === 0n) return false;
  let odd = value - 1n, powers = 0;
  while (odd % 2n === 0n) {
    odd /= 2n; powers++; budget.charge();
    const checkpoint = budget.checkpointWork();
    if (checkpoint) await checkpoint;
  }
  // These witnesses prove primality below 2^64 and screen larger composites.
  for (const witness of [2n, 325n, 9375n, 28178n, 450775n, 9780504n, 1795265022n]) {
    const base = witness % value;
    if (base === 0n) continue;
    let result = await modularPower(base, odd, value, budget);
    if (result === 1n || result === value - 1n) continue;
    let passed = false;
    for (let power = 1; power < powers; power++) {
      budget.charge();
      result = result * result % value;
      { const cp = budget.checkpointWork(); if (cp) await cp; }
      if (result === value - 1n) { passed = true; break; }
    }
    if (!passed) return false;
  }
  if (value < 1n << 64n) return true;

  // Lucas's primality criterion: fully factor n-1, then prove that for every
  // prime q dividing n-1 a witness has order divisible by q's full power.
  // The GCD condition makes this an exact proof, not a probable-prime result.
  const predecessorFactors: bigint[] = [];
  await collectFactors(value - 1n, predecessorFactors, budget);
  for (const prime of new Set(predecessorFactors)) {
    for (let witness = 2n; ; witness++) {
      if (await modularPower(witness, value - 1n, value, budget) !== 1n) return false;
      const power = await modularPower(witness, (value - 1n) / prime, value, budget);
      const divisor = await gcd(value, (power + value - 1n) % value, budget);
      if (divisor === 1n) break;
      if (divisor !== value) return false;
    }
  }
  return true;
}

// Pollard rho batches GCDs while keeping every iteration charged and cancellable.
// Restarting the polynomial handles cycles that contain every factor at once.
async function splitComposite(value: bigint, budget: Budget): Promise<bigint> {
  for (let constant = 1n; ; constant++) {
    let slow = 2n, fast = 2n, batchSize = 64;
    for (let iteration = 0; iteration < 131072; iteration += batchSize) {
      const previousSlow = slow, previousFast = fast;
      let product = 1n;
      for (let step = 0; step < batchSize; step++) {
        budget.charge(4);
        slow = (slow * slow + constant) % value;
        fast = (fast * fast + constant) % value;
        fast = (fast * fast + constant) % value;
        product = product * (slow > fast ? slow - fast : fast - slow) % value;
        const checkpoint = budget.checkpointWork();
        if (checkpoint) await checkpoint;
      }
      const divisor = await gcd(value, product, budget);
      if (divisor === value) {
        if (batchSize === 1) break;
        // Replay this batch individually so small factors are not lost together.
        slow = previousSlow; fast = previousFast; batchSize = 1;
        continue;
      }
      if (divisor > 1n) return divisor;
    }
  }
}

async function collectFactors(value: bigint, factors: bigint[], budget: Budget): Promise<void> {
  if (value === 1n) return;
  // Bound each recursive frame's BigInts, factor arrays and primality proof.
  const retained = 512 + value.toString(2).length * 16;
  const release = budget.retain(retained);
  try {
    budget.charge();
    const checkpoint = budget.checkpointWork();
    if (checkpoint) await checkpoint;
    if (value === 2n || await isPrime(value, budget)) {
      factors.push(value);
      return;
    }
    const divisor = value % 2n === 0n ? 2n : await splitComposite(value, budget);
    await collectFactors(divisor, factors, budget);
    await collectFactors(value / divisor, factors, budget);
  } finally {
    release();
  }
}

function prime32Sync(n: number): boolean {
  if (n < 2) return false;
  if (n === 2 || n === 3 || n === 5 || n === 7) return true;
  if ((n & 1) === 0 || n % 3 === 0) return false;
  const bn = BigInt(n);
  let odd = bn - 1n;
  let powers = 0;
  while ((odd & 1n) === 0n) { odd >>= 1n; powers++; }
  for (const witness of [2n, 7n, 61n]) {
    if (bn <= witness) break;
    let base = witness % bn;
    if (base === 0n) continue;
    let exp = odd;
    let res = 1n;
    while (exp > 0n) {
      if ((exp & 1n) === 1n) res = (res * base) % bn;
      base = (base * base) % bn;
      exp >>= 1n;
    }
    if (res === 1n || res === bn - 1n) continue;
    let passed = false;
    for (let r = 1; r < powers; r++) {
      res = (res * res) % bn;
      if (res === bn - 1n) { passed = true; break; }
    }
    if (!passed) return false;
  }
  return true;
}

export async function factorRecord(value: bigint, budget: Budget, exponents: boolean): Promise<{ record: string; release: () => void }> {
  let remaining = value;
  const factors: bigint[] = [];
  let checkPrime = true;
  const unlimitedWork = budget.limits.maxWork === Infinity;
  const releases = [budget.retain(512)];
  try {
    for (let divisor = 2n; divisor * divisor <= remaining; divisor = divisor === 2n ? 3n : divisor + 2n) {
      if (checkPrime && unlimitedWork && remaining > 256n && remaining <= 4_294_967_295n && prime32Sync(Number(remaining))) {
        budget.charge(1024);
        { const cp = budget.checkpointWork(); if (cp) await cp; }
        break;
      }
      if (checkPrime && remaining > 4_294_967_295n) {
        const factorBytes = remaining.toString(2).length * 16;
        releases.push(budget.retain(factorBytes));
        const tail: bigint[] = [];
        await collectFactors(remaining, tail, budget);
        tail.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
        factors.push(...tail);
        remaining = 1n;
        break;
      }
      checkPrime = false;
      for (;;) {
        budget.charge();
        { const cp = budget.checkpointWork(); if (cp) await cp; }
        if (remaining % divisor !== 0n) break;
        budget.charge(2);
        releases.push(budget.retain(16));
        factors.push(divisor);
        remaining /= divisor;
        checkPrime = true;
      }
    }
    if (remaining > 1n) factors.push(remaining);
    budget.charge(1 + factors.length * 11);
    let record = `${value}:`;
    for (let index = 0; index < factors.length; index++) {
      const factor = factors[index];
      let exponent = 1;
      if (exponents) {
        while (factors[index + 1] === factor) { exponent++; index++; }
      }
      const part = ` ${factor}${exponent > 1 ? `^${exponent}` : ""}`;
      budget.outputRoom(record.length + part.length + 1);
      releases.push(budget.retain(part.length * 2));
      record += part;
    }
    const release = budget.retain((record.length + 1) * 2);
    return { record: `${record}\n`, release };
  } finally { for (const release of releases) release(); }
}
