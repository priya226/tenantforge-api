import { randomBytes } from 'node:crypto';

import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { sha256Hex } from '../common/sha256.js';
import type { Transaction } from '../database/transaction-runner.js';
import { ApiKey } from './api-key.entity.js';
import { ApiKeyRepository } from './api-key.repository.js';

export const MAX_ACTIVE_API_KEYS = 20;

const KEY_PATTERN = /^tf_[A-Za-z0-9_-]{43}$/;
const PREFIX_LENGTH = 11;

export type ApiKeyView = Pick<
  ApiKey,
  | 'id'
  | 'name'
  | 'prefix'
  | 'createdBy'
  | 'createdAt'
  | 'revokedAt'
  | 'revokedBy'
>;

export type CreatedApiKey = ApiKeyView & { key: string };

/** The app calling the SDK routes: which key it used and whose flags it may read. */
export interface ApiKeyClient {
  keyId: string;
  companyId: string;
}

@Injectable()
export class ApiKeysService {
  constructor(private readonly keys: ApiKeyRepository) {}

  /** Creates a key (409 past the limit); the raw key is returned only here and never stored. */
  async create(
    companyId: string,
    name: string,
    createdBy: string,
    tx: Transaction,
  ): Promise<CreatedApiKey> {
    const keys = this.keys.withTransaction(tx);
    if ((await keys.countActive(companyId)) >= MAX_ACTIVE_API_KEYS) {
      throw new ConflictException(
        `A company can have at most ${MAX_ACTIVE_API_KEYS} active API keys. Revoke one first.`,
      );
    }
    const raw = `tf_${randomBytes(32).toString('base64url')}`;
    const saved = await keys.save(
      keys.create({
        companyId,
        name: name.trim(),
        prefix: raw.slice(0, PREFIX_LENGTH),
        keyHash: sha256Hex(raw),
        createdBy,
        revokedAt: null,
        revokedBy: null,
      }),
    );
    return { ...this.view(saved), key: raw };
  }

  /** The company's keys, newest first, without their hashes. */
  async list(companyId: string): Promise<ApiKeyView[]> {
    const keys = await this.keys.findByCompany(companyId);
    return keys.map((key) => this.view(key));
  }

  /** Revokes the company's key; 404 if it has no such key. Revoking twice changes nothing. */
  async revoke(
    companyId: string,
    id: string,
    revokedBy: string,
  ): Promise<void> {
    const key = await this.keys.findOneBy({ id, companyId });
    if (!key) {
      throw new NotFoundException(`API key ${id} not found`);
    }
    await this.keys.revoke(id, revokedBy, new Date());
  }

  /** The caller behind a raw key; 401 unless it is a live key. */
  async authenticate(raw: string | undefined): Promise<ApiKeyClient> {
    const key =
      raw && KEY_PATTERN.test(raw)
        ? await this.keys.findByHash(sha256Hex(raw))
        : null;
    if (!key || key.revokedAt) {
      throw new UnauthorizedException('Missing or invalid API key');
    }
    return { keyId: key.id, companyId: key.companyId };
  }

  /** Soft-deletes every key of the company (company cascade). */
  async softDeleteByCompany(companyId: string, tx: Transaction): Promise<void> {
    await this.keys.withTransaction(tx).softDeleteBy({ companyId });
  }

  private view(key: ApiKey): ApiKeyView {
    return {
      id: key.id,
      name: key.name,
      prefix: key.prefix,
      createdBy: key.createdBy,
      createdAt: key.createdAt,
      revokedAt: key.revokedAt,
      revokedBy: key.revokedBy,
    };
  }
}
