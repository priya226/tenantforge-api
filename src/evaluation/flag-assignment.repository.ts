import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { BaseRepository } from '../common/base.repository.js';
import { FlagAssignment } from './flag-assignment.entity.js';

/** One COUNT pool of one flag, always with its company. */
export interface PoolRef {
  companyId: string;
  flagId: string;
  pool: string;
}

@Injectable()
export class FlagAssignmentRepository extends BaseRepository<FlagAssignment> {
  constructor(
    @InjectRepository(FlagAssignment) repo: Repository<FlagAssignment>,
  ) {
    super(repo);
  }

  /** The user's place in this pool, or null. */
  findForUser(ref: PoolRef, userKey: string): Promise<FlagAssignment | null> {
    return this.findOneBy({ ...ref, userKey });
  }

  /** How many places in this pool are taken. */
  countInPool(ref: PoolRef): Promise<number> {
    return this.count({ ...ref });
  }

  /** Gives the user a place in this pool; UniqueViolationError if they already have one. */
  add(ref: PoolRef, userKey: string): Promise<FlagAssignment> {
    return this.save(this.create({ ...ref, userKey }));
  }
}
