import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { BaseRepository } from '../common/base.repository.js';
import { ApiKey } from './api-key.entity.js';

@Injectable()
export class ApiKeyRepository extends BaseRepository<ApiKey> {
  constructor(@InjectRepository(ApiKey) repo: Repository<ApiKey>) {
    super(repo);
  }

  /** The company's keys (revoked ones too), newest first. */
  findByCompany(companyId: string): Promise<ApiKey[]> {
    return this.find({ where: { companyId }, order: { createdAt: 'DESC' } });
  }

  /** The active key with this hash, or null. */
  findByHash(keyHash: string): Promise<ApiKey | null> {
    return this.findOneBy({ keyHash });
  }

  /** How many keys of the company are not revoked. */
  countActive(companyId: string): Promise<number> {
    return this.count({ companyId, revokedAt: IsNull() });
  }

  /** Marks the key revoked unless it already is; false if nothing changed. */
  async revoke(id: string, revokedBy: string, at: Date): Promise<boolean> {
    const result = await this.repo.update(
      { id, revokedAt: IsNull(), isDeleted: false },
      { revokedAt: at, revokedBy },
    );
    return (result.affected ?? 0) === 1;
  }
}
