import type { SdkFlag } from '../flags/flags.service.js';
import {
  bucketOf,
  type EvalFlag,
  type EvalRule,
  evaluate,
  FALLBACK_POOL,
  rulePool,
} from './evaluate.js';

const flag = (overrides: Partial<EvalFlag> = {}): EvalFlag => ({
  key: 'new-checkout',
  enabled: true,
  rolloutType: 'PERCENT',
  rolloutValue: 100,
  rules: [],
  ...overrides,
});

const percentRule = (
  attribute: string,
  value: string,
  rolloutValue: number,
): EvalRule => ({ attribute, value, rolloutType: 'PERCENT', rolloutValue });

const user = (id: string, attributes: Record<string, string> = {}) => ({
  id,
  attributes,
});

const users = (n: number) =>
  Array.from({ length: n }, (_, i) => user(`user-${i}`));

describe('bucketOf', () => {
  it.each([
    ['new-checkout', 'user-1', 83],
    ['new-checkout', 'user-2', 61],
    ['new-checkout', 'user-3', 40],
    ['beta-search', 'user-1', 19],
    ['beta-search', 'user-2', 14],
  ])('bucketOf(%s, %s) = %i (same value in every SDK)', (key, id, bucket) => {
    expect(bucketOf(key, id)).toBe(bucket);
  });

  it('is always a whole number 0-99', () => {
    for (const u of users(1000)) {
      const b = bucketOf('new-checkout', u.id);
      expect(Number.isInteger(b) && b >= 0 && b < 100).toBe(true);
    }
  });
});

describe('evaluate', () => {
  describe('the flag switch', () => {
    it('is OFF when the flag is disabled, whatever the rules say', () => {
      const off = flag({
        enabled: false,
        rules: [percentRule('country', 'IN', 100)],
      });

      expect(evaluate(off, user('user-1', { country: 'IN' }))).toEqual({
        kind: 'OFF',
      });
    });

    it('is OFF for a disabled COUNT flag, without asking for a place', () => {
      const off = flag({
        enabled: false,
        rolloutType: 'COUNT',
        rolloutValue: 10,
      });

      expect(evaluate(off, user('user-1'))).toEqual({ kind: 'OFF' });
    });
  });

  describe('PERCENT', () => {
    it('100% is ON and 0% is OFF for everyone', () => {
      for (const u of users(200)) {
        expect(evaluate(flag({ rolloutValue: 100 }), u)).toEqual({
          kind: 'ON',
        });
        expect(evaluate(flag({ rolloutValue: 0 }), u)).toEqual({
          kind: 'OFF',
        });
      }
    });

    it('is ON exactly when bucket < percent', () => {
      // user-3 is in bucket 40 for new-checkout
      expect(evaluate(flag({ rolloutValue: 40 }), user('user-3'))).toEqual({
        kind: 'OFF',
      });
      expect(evaluate(flag({ rolloutValue: 41 }), user('user-3'))).toEqual({
        kind: 'ON',
      });
    });

    it('gives the same user the same answer every time', () => {
      const f = flag({ rolloutValue: 50 });
      const first = evaluate(f, user('user-42'));

      for (let i = 0; i < 20; i++) {
        expect(evaluate(f, user('user-42'))).toEqual(first);
      }
    });

    it('raising the percent only adds users, never removes one', () => {
      const all = users(2000);
      const onAt20 = all.filter(
        (u) => evaluate(flag({ rolloutValue: 20 }), u).kind === 'ON',
      );

      for (const u of onAt20) {
        expect(evaluate(flag({ rolloutValue: 30 }), u).kind).toBe('ON');
      }
    });

    it('turns on roughly that share of users', () => {
      const on = users(10_000).filter(
        (u) => evaluate(flag({ rolloutValue: 30 }), u).kind === 'ON',
      ).length;

      expect(on).toBeGreaterThan(2850);
      expect(on).toBeLessThan(3150);
    });

    it('splits users differently per flag (the flag key is in the hash)', () => {
      const all = users(500);
      const a = all.map(
        (u) => evaluate(flag({ key: 'flag-a', rolloutValue: 50 }), u).kind,
      );
      const b = all.map(
        (u) => evaluate(flag({ key: 'flag-b', rolloutValue: 50 }), u).kind,
      );

      expect(a).not.toEqual(b);
    });
  });

  describe('rules', () => {
    const india100 = flag({
      rolloutValue: 0,
      rules: [percentRule('country', 'IN', 100)],
    });

    it("a matching user gets the rule's rollout, others the flag's", () => {
      expect(evaluate(india100, user('user-1', { country: 'IN' }))).toEqual({
        kind: 'ON',
      });
      expect(evaluate(india100, user('user-1', { country: 'US' }))).toEqual({
        kind: 'OFF',
      });
    });

    it('matches exact, case-sensitive values only', () => {
      expect(evaluate(india100, user('user-1', { country: 'in' })).kind).toBe(
        'OFF',
      );
      expect(evaluate(india100, user('user-1', { country: 'IN ' })).kind).toBe(
        'OFF',
      );
    });

    it('does not match when the user lacks the attribute', () => {
      expect(evaluate(india100, user('user-1')).kind).toBe('OFF');
    });

    it('uses the first matching rule, in the saved order', () => {
      const pro = user('user-1', { country: 'IN', plan: 'pro' });
      const indiaFirst = flag({
        rules: [
          percentRule('country', 'IN', 0),
          percentRule('plan', 'pro', 100),
        ],
      });
      const proFirst = flag({
        rules: [
          percentRule('plan', 'pro', 100),
          percentRule('country', 'IN', 0),
        ],
      });

      expect(evaluate(indiaFirst, pro)).toEqual({ kind: 'OFF' });
      expect(evaluate(proFirst, pro)).toEqual({ kind: 'ON' });
    });

    it('skips non-matching rules to reach a later match', () => {
      const f = flag({
        rolloutValue: 0,
        rules: [
          percentRule('country', 'US', 0),
          percentRule('plan', 'pro', 100),
        ],
      });

      expect(
        evaluate(f, user('user-1', { country: 'IN', plan: 'pro' })),
      ).toEqual({ kind: 'ON' });
    });
  });

  describe('COUNT', () => {
    it("asks for a place in the rule's pool when a COUNT rule matches", () => {
      const f = flag({
        rules: [
          {
            attribute: 'country',
            value: 'IN',
            rolloutType: 'COUNT',
            rolloutValue: 10,
          },
        ],
      });

      expect(evaluate(f, user('user-1', { country: 'IN' }))).toEqual({
        kind: 'CLAIM',
        pool: 'country=IN',
        limit: 10,
      });
    });

    it('asks for a place in the fallback pool when the flag itself is COUNT', () => {
      const f = flag({ rolloutType: 'COUNT', rolloutValue: 100 });

      expect(evaluate(f, user('user-1'))).toEqual({
        kind: 'CLAIM',
        pool: FALLBACK_POOL,
        limit: 100,
      });
    });

    it('a matching PERCENT rule wins over a COUNT flag: no place needed', () => {
      const f = flag({
        rolloutType: 'COUNT',
        rolloutValue: 5,
        rules: [percentRule('plan', 'pro', 100)],
      });

      expect(evaluate(f, user('user-1', { plan: 'pro' }))).toEqual({
        kind: 'ON',
      });
      expect(evaluate(f, user('user-1', { plan: 'free' }))).toEqual({
        kind: 'CLAIM',
        pool: FALLBACK_POOL,
        limit: 5,
      });
    });
  });

  it('accepts a flag exactly as GET /sdk/flags returns it', () => {
    const fromSdk: SdkFlag = {
      key: 'new-checkout',
      enabled: true,
      rolloutType: 'PERCENT',
      rolloutValue: 100,
      rules: [],
      version: 3,
    };

    expect(evaluate(fromSdk, user('user-1'))).toEqual({ kind: 'ON' });
  });
});

describe('rulePool', () => {
  it('is "attribute=value"; a value may itself contain "="', () => {
    expect(rulePool(percentRule('country', 'IN', 1))).toBe('country=IN');
    expect(rulePool(percentRule('ref', 'utm=mail', 1))).toBe('ref=utm=mail');
  });
});
