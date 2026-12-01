import { Injectable } from '@nestjs/common';

import { UniqueViolationError } from '../common/unique-violation.error.js';
import type { Transaction } from '../database/transaction-runner.js';
import {
  type Decision,
  type EvalFlag,
  type EvalUser,
  evaluate,
} from './evaluate.js';
import { FlagAssignmentRepository } from './flag-assignment.repository.js';
import type { PoolRef } from './flag-assignment.repository.js';

/** A stored flag: what evaluate() needs plus the ids that name its COUNT pools. */
export type StoredFlag = EvalFlag & { id: string; companyId: string };

@Injectable()
export class EvaluationService {
  constructor(private readonly assignments: FlagAssignmentRepository) {}

  /** ON/OFF without taking a lock, or null when the user must claim a place under the flag lock. */
  async quickAnswer(flag: StoredFlag, user: EvalUser): Promise<boolean | null> {
    const decision = evaluate(flag, user);
    if (decision.kind !== 'CLAIM') {
      return decision.kind === 'ON';
    }
    const ref = poolOf(flag, decision);
    if (await this.hasPlace(ref, user.id)) {
      return true;
    }
    if (await this.isFull(ref, decision.limit)) {
      return false;
    }
    return null;
  }

  /** ON/OFF for a flag the caller has locked; claims a COUNT place if one is free. */
  async answerLocked(
    flag: StoredFlag,
    user: EvalUser,
    tx: Transaction,
  ): Promise<boolean> {
    const decision = evaluate(flag, user);
    if (decision.kind !== 'CLAIM') {
      return decision.kind === 'ON';
    }
    return this.claim(poolOf(flag, decision), user.id, decision.limit, tx);
  }

  /** True if the user already holds a place in this pool (no lock). */
  async hasPlace(ref: PoolRef, userKey: string): Promise<boolean> {
    return (await this.assignments.findForUser(ref, userKey)) !== null;
  }

  /** True if every place in this pool is taken (no lock, may be briefly stale). */
  async isFull(ref: PoolRef, limit: number): Promise<boolean> {
    return (await this.assignments.countInPool(ref)) >= limit;
  }

  /** Gives the user a place if one is free; caller must hold the flag lock. True means ON. */
  async claim(
    ref: PoolRef,
    userKey: string,
    limit: number,
    tx: Transaction,
  ): Promise<boolean> {
    const assignments = this.assignments.withTransaction(tx);
    if (await assignments.findForUser(ref, userKey)) {
      return true;
    }
    if ((await assignments.countInPool(ref)) >= limit) {
      return false;
    }
    try {
      await assignments.add(ref, userKey);
    } catch (error) {
      if (error instanceof UniqueViolationError) {
        return true;
      }
      throw error;
    }
    return true;
  }
}

function poolOf(
  flag: StoredFlag,
  decision: Extract<Decision, { kind: 'CLAIM' }>,
): PoolRef {
  return { companyId: flag.companyId, flagId: flag.id, pool: decision.pool };
}
