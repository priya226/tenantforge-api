import { UniqueViolationError } from '../common/unique-violation.error.js';
import { EvaluationService, type StoredFlag } from './evaluation.service.js';
import { FlagAssignment } from './flag-assignment.entity.js';
import type { FlagAssignmentRepository } from './flag-assignment.repository.js';

const TX = 'tx' as never;
const REF = { companyId: 'c1', flagId: 'f1', pool: '*' };
const USER = { id: 'u1', attributes: { plan: 'pro' } };
const flag = (over: Partial<StoredFlag> = {}): StoredFlag => ({
  id: 'f1',
  companyId: 'c1',
  key: 'new-checkout',
  enabled: true,
  rolloutType: 'COUNT',
  rolloutValue: 5,
  rules: [],
  ...over,
});

describe('EvaluationService', () => {
  const repo = {
    findForUser: vi.fn(),
    countInPool: vi.fn(),
    add: vi.fn(),
    withTransaction: vi.fn(),
  };
  const service = new EvaluationService(
    repo as unknown as FlagAssignmentRepository,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    repo.withTransaction.mockReturnValue(repo);
    repo.findForUser.mockResolvedValue(null);
    repo.countInPool.mockResolvedValue(0);
    repo.add.mockResolvedValue(new FlagAssignment());
  });

  describe('quickAnswer', () => {
    it('answers OFF for a disabled flag without touching places', async () => {
      await expect(
        service.quickAnswer(flag({ enabled: false }), USER),
      ).resolves.toBe(false);
      expect(repo.findForUser).not.toHaveBeenCalled();
    });

    it('answers a PERCENT flag from the bucket', async () => {
      await expect(
        service.quickAnswer(
          flag({ rolloutType: 'PERCENT', rolloutValue: 100 }),
          USER,
        ),
      ).resolves.toBe(true);
      expect(repo.findForUser).not.toHaveBeenCalled();
    });

    it('answers ON when the user already holds a place', async () => {
      repo.findForUser.mockResolvedValue(new FlagAssignment());

      await expect(service.quickAnswer(flag(), USER)).resolves.toBe(true);
      expect(repo.findForUser).toHaveBeenCalledWith(REF, 'u1');
      expect(repo.countInPool).not.toHaveBeenCalled();
    });

    it('answers OFF when the pool is full', async () => {
      repo.countInPool.mockResolvedValue(5);

      await expect(service.quickAnswer(flag(), USER)).resolves.toBe(false);
    });

    it('returns null when a place may be free', async () => {
      repo.countInPool.mockResolvedValue(4);

      await expect(service.quickAnswer(flag(), USER)).resolves.toBeNull();
      expect(repo.add).not.toHaveBeenCalled();
    });

    it("uses the matching rule's pool", async () => {
      const rules = [
        {
          attribute: 'plan',
          value: 'pro',
          rolloutType: 'COUNT' as const,
          rolloutValue: 2,
        },
      ];
      repo.countInPool.mockResolvedValue(2);

      await expect(service.quickAnswer(flag({ rules }), USER)).resolves.toBe(
        false,
      );
      expect(repo.countInPool).toHaveBeenCalledWith({
        ...REF,
        pool: 'plan=pro',
      });
    });
  });

  describe('answerLocked', () => {
    it('answers OFF for a flag disabled while waiting for the lock', async () => {
      await expect(
        service.answerLocked(flag({ enabled: false }), USER, TX),
      ).resolves.toBe(false);
      expect(repo.add).not.toHaveBeenCalled();
    });

    it('claims a place in the pool inside the transaction', async () => {
      await expect(service.answerLocked(flag(), USER, TX)).resolves.toBe(true);
      expect(repo.withTransaction).toHaveBeenCalledWith(TX);
      expect(repo.add).toHaveBeenCalledWith(REF, 'u1');
    });
  });

  describe('hasPlace', () => {
    it('is true when the user has a place', async () => {
      repo.findForUser.mockResolvedValue(new FlagAssignment());

      await expect(service.hasPlace(REF, 'u1')).resolves.toBe(true);
      expect(repo.findForUser).toHaveBeenCalledWith(REF, 'u1');
    });

    it('is false when the user has no place', async () => {
      await expect(service.hasPlace(REF, 'u1')).resolves.toBe(false);
    });
  });

  describe('isFull', () => {
    it('is true when taken places reach the limit', async () => {
      repo.countInPool.mockResolvedValue(3);

      await expect(service.isFull(REF, 3)).resolves.toBe(true);
    });

    it('is false while places are left', async () => {
      repo.countInPool.mockResolvedValue(2);

      await expect(service.isFull(REF, 3)).resolves.toBe(false);
    });
  });

  describe('claim', () => {
    it('keeps an existing place without counting or inserting', async () => {
      repo.findForUser.mockResolvedValue(new FlagAssignment());

      await expect(service.claim(REF, 'u1', 1, TX)).resolves.toBe(true);
      expect(repo.withTransaction).toHaveBeenCalledWith(TX);
      expect(repo.countInPool).not.toHaveBeenCalled();
      expect(repo.add).not.toHaveBeenCalled();
    });

    it('says no when the pool is full', async () => {
      repo.countInPool.mockResolvedValue(5);

      await expect(service.claim(REF, 'u1', 5, TX)).resolves.toBe(false);
      expect(repo.add).not.toHaveBeenCalled();
    });

    it('adds the user when a place is free', async () => {
      repo.countInPool.mockResolvedValue(4);

      await expect(service.claim(REF, 'u1', 5, TX)).resolves.toBe(true);
      expect(repo.add).toHaveBeenCalledWith(REF, 'u1');
    });

    it('treats a duplicate insert as already placed', async () => {
      repo.add.mockRejectedValue(new UniqueViolationError());

      await expect(service.claim(REF, 'u1', 5, TX)).resolves.toBe(true);
    });

    it('rethrows other insert errors', async () => {
      repo.add.mockRejectedValue(new Error('db down'));

      await expect(service.claim(REF, 'u1', 5, TX)).rejects.toThrow('db down');
    });
  });
});
