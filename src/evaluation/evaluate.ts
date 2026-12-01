import { createHash } from 'node:crypto';

export type EvalRollout = {
  rolloutType: 'PERCENT' | 'COUNT';
  rolloutValue: number;
};

export type EvalRule = EvalRollout & { attribute: string; value: string };

/** A flag as an SDK holds it in memory (the GET /sdk/flags shape). */
export type EvalFlag = EvalRollout & {
  key: string;
  enabled: boolean;
  rules: EvalRule[];
};

/** The end user being checked: a stable id plus string attributes such as country or plan. */
export interface EvalUser {
  id: string;
  attributes: Record<string, string>;
}

/** ON / OFF, or "ask the server for a place in this COUNT pool". */
export type Decision =
  | { kind: 'ON' }
  | { kind: 'OFF' }
  | { kind: 'CLAIM'; pool: string; limit: number };

/** Pool of users who match no rule (the flag's own COUNT rollout). */
export const FALLBACK_POOL = '*';

/** Pool of a COUNT rule: "attribute=value" (attributes can't contain "="). */
export function rulePool(rule: EvalRule): string {
  return `${rule.attribute}=${rule.value}`;
}

/** The user's bucket 0-99 for this flag: first 4 bytes of sha256("flagKey:userId"), big-endian, mod 100. */
export function bucketOf(flagKey: string, userId: string): number {
  // hash "flagKey:userId" so each flag splits users differently
  const hash = createHash('sha256').update(`${flagKey}:${userId}`).digest();
  // first 4 bytes of hash, read as big-endian uint32
  const bucket = hash.readUInt32BE(0) % 100;
  // return bucket
  return bucket;
}

/** Decides the flag for one user: disabled → OFF; first matching rule, else the flag's rollout; PERCENT by bucket, COUNT → CLAIM. */
export function evaluate(flag: EvalFlag, user: EvalUser): Decision {
  // if flag.enabled is false, return OFF
  if (!flag.enabled) {
    // step 1: kill switch
    return { kind: 'OFF' };
  }
  // check each rule in order
  for (const rule of flag.rules) {
    // step 2: rules, in saved order
    if (user.attributes[rule.attribute] === rule.value) {
      //   does this rule match the user?
      if (rule.rolloutType === 'COUNT') {
        //   COUNT: only the server can count
        return {
          kind: 'CLAIM',
          pool: rulePool(rule),
          limit: rule.rolloutValue,
        };
      }
      const bucket = bucketOf(flag.key, user.id); //   PERCENT: the user's ticket 0-99
      return bucket < rule.rolloutValue ? { kind: 'ON' } : { kind: 'OFF' };
      //   ticket below the percent → ON
    }
  }
  // step 3: nobody matched, so use the flag's own rollout
  if (flag.rolloutType === 'COUNT') {
    return { kind: 'CLAIM', pool: FALLBACK_POOL, limit: flag.rolloutValue };
  }
  const bucket = bucketOf(flag.key, user.id);
  return bucket < flag.rolloutValue ? { kind: 'ON' } : { kind: 'OFF' };
}
