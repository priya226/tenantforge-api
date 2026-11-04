import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { sha256Hex } from '../common/sha256.js';
import { ApiKey } from './api-key.entity.js';
import { ApiKeyRepository } from './api-key.repository.js';
import { ApiKeysService, MAX_ACTIVE_API_KEYS } from './api-keys.service.js';

const TX = 'tx' as never;
const COMPANY_ID = 'c1';

describe('ApiKeysService', () => {
  const repo = {
    create: vi.fn((data: Partial<ApiKey>) => Object.assign(new ApiKey(), data)),
    save: vi.fn((key: ApiKey) =>
      Promise.resolve(Object.assign(key, { id: 'k1', createdAt: new Date(0) })),
    ),
    countActive: vi.fn(),
    findByCompany: vi.fn(),
    findByHash: vi.fn(),
    findOneBy: vi.fn(),
    revoke: vi.fn(),
    softDeleteBy: vi.fn(),
    withTransaction: vi.fn(),
  };
  const service = new ApiKeysService(repo as unknown as ApiKeyRepository);

  beforeEach(() => {
    vi.clearAllMocks();
    repo.withTransaction.mockReturnValue(repo);
    repo.countActive.mockResolvedValue(0);
  });

  describe('create', () => {
    it('returns the raw key once and stores only its hash and prefix', async () => {
      const created = await service.create(COMPANY_ID, ' Checkout ', 'u1', TX);

      expect(created.key).toMatch(/^tf_[A-Za-z0-9_-]{43}$/);
      const saved = repo.save.mock.calls[0][0];
      expect(saved).toMatchObject({
        companyId: COMPANY_ID,
        name: 'Checkout',
        createdBy: 'u1',
        prefix: created.key.slice(0, 11),
        keyHash: sha256Hex(created.key),
        revokedAt: null,
      });
      expect(Object.values(saved)).not.toContain(created.key);
      expect(created).not.toHaveProperty('keyHash');
      expect(repo.withTransaction).toHaveBeenCalledWith(TX);
    });

    it('makes a different key every time', async () => {
      const a = await service.create(COMPANY_ID, 'a', 'u1', TX);
      const b = await service.create(COMPANY_ID, 'b', 'u1', TX);

      expect(a.key).not.toBe(b.key);
    });

    it(`rejects a ${MAX_ACTIVE_API_KEYS + 1}th active key with 409`, async () => {
      repo.countActive.mockResolvedValue(MAX_ACTIVE_API_KEYS);

      await expect(
        service.create(COMPANY_ID, 'one too many', 'u1', TX),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  it('lists keys without their hashes', async () => {
    repo.findByCompany.mockResolvedValue([
      Object.assign(new ApiKey(), { id: 'k1', name: 'a', keyHash: 'h' }),
    ]);

    const keys = await service.list(COMPANY_ID);

    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ id: 'k1', name: 'a' });
    expect(keys[0]).not.toHaveProperty('keyHash');
  });

  describe('revoke', () => {
    it('revokes a key of the company', async () => {
      repo.findOneBy.mockResolvedValue(new ApiKey());

      await service.revoke(COMPANY_ID, 'k1', 'u1');

      expect(repo.findOneBy).toHaveBeenCalledWith({
        id: 'k1',
        companyId: COMPANY_ID,
      });
      expect(repo.revoke).toHaveBeenCalledWith('k1', 'u1', expect.any(Date));
    });

    it('returns 404 for a key of another company or an unknown key', async () => {
      repo.findOneBy.mockResolvedValue(null);

      await expect(
        service.revoke(COMPANY_ID, 'k1', 'u1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(repo.revoke).not.toHaveBeenCalled();
    });
  });

  describe('authenticate', () => {
    const raw = `tf_${'a'.repeat(43)}`;

    it('returns the key and its company for a live key', async () => {
      repo.findByHash.mockResolvedValue(
        Object.assign(new ApiKey(), {
          id: 'k1',
          companyId: COMPANY_ID,
          revokedAt: null,
        }),
      );

      await expect(service.authenticate(raw)).resolves.toEqual({
        keyId: 'k1',
        companyId: COMPANY_ID,
      });
      expect(repo.findByHash).toHaveBeenCalledWith(sha256Hex(raw));
    });

    it.each([undefined, '', 'tf_short', `xx_${'a'.repeat(43)}`])(
      'rejects %j with 401 without a database lookup',
      async (bad) => {
        await expect(service.authenticate(bad)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        expect(repo.findByHash).not.toHaveBeenCalled();
      },
    );

    it('rejects an unknown or revoked key with 401', async () => {
      repo.findByHash.mockResolvedValueOnce(null);
      await expect(service.authenticate(raw)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      repo.findByHash.mockResolvedValueOnce(
        Object.assign(new ApiKey(), { revokedAt: new Date() }),
      );
      await expect(service.authenticate(raw)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
});
