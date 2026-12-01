import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource, type QueryRunner } from 'typeorm';

import {
  ADMIN,
  createE2eApp,
  createTenant,
  login,
  PASSWORD,
  resetDatabase,
  type Tenant,
} from './e2e-app.js';

interface ApiKeyBody {
  id: string;
  name: string;
  prefix: string;
  key?: string;
  revokedAt: string | null;
  revokedBy: string | null;
}

interface SdkFlagList {
  flags: Record<string, unknown>[];
}

describe('API keys and SDK (e2e)', () => {
  let app: INestApplication<App>;
  let platformToken: string;
  let acme: Tenant;
  let globex: Tenant;
  let adminAuth: { Authorization: string };

  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createKey(
    name = 'Checkout server',
    auth = adminAuth,
  ): Promise<ApiKeyBody & { key: string }> {
    const res = await http()
      .post('/api-keys')
      .set(auth)
      .send({ name })
      .expect(201);
    return res.body as ApiKeyBody & { key: string };
  }

  function sdkFlags(key: string, status = 200) {
    return http().get('/sdk/flags').set('X-Api-Key', key).expect(status);
  }

  beforeAll(async () => {
    app = await createE2eApp();
  });

  beforeEach(async () => {
    await resetDatabase(app);
    platformToken = (await login(app, ADMIN.email, ADMIN.password)).accessToken;
    acme = await createTenant(app, platformToken, 'Acme');
    globex = await createTenant(app, platformToken, 'Globex');
    adminAuth = bearer(
      (await login(app, acme.adminEmail, PASSWORD)).accessToken,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  describe('/api-keys', () => {
    it('creates a key, shows it once, and stores only its hash', async () => {
      const created = await createKey('  Checkout server  ');

      expect(created).toMatchObject({
        name: 'Checkout server',
        prefix: created.key.slice(0, 11),
        revokedAt: null,
      });
      expect(created.key).toMatch(/^tf_[A-Za-z0-9_-]{43}$/);
      expect(created).not.toHaveProperty('keyHash');

      const rows: { key_hash: string; created_by: string }[] = await app
        .get(DataSource)
        .query('SELECT key_hash, created_by FROM api_key WHERE id = $1', [
          created.id,
        ]);
      expect(rows[0].key_hash).not.toBe(created.key);
      expect(rows[0].key_hash).toHaveLength(64);
      expect(rows[0].created_by).toBe(acme.adminId);

      const list = await http().get('/api-keys').set(adminAuth).expect(200);
      const keys = list.body as ApiKeyBody[];
      expect(keys).toHaveLength(1);
      expect(keys[0]).not.toHaveProperty('key');
      expect(keys[0]).not.toHaveProperty('keyHash');
    });

    it('lists only own company keys, newest first', async () => {
      await createKey('first');
      await createKey('second');
      const globexAdmin = await login(app, globex.adminEmail, PASSWORD);
      await createKey('other', bearer(globexAdmin.accessToken));

      const res = await http().get('/api-keys').set(adminAuth).expect(200);

      expect((res.body as ApiKeyBody[]).map((k) => k.name)).toEqual([
        'second',
        'first',
      ]);
    });

    it('rejects a blank or too long name with 400', async () => {
      await http()
        .post('/api-keys')
        .set(adminAuth)
        .send({ name: '   ' })
        .expect(400);
      await http()
        .post('/api-keys')
        .set(adminAuth)
        .send({ name: 'x'.repeat(101) })
        .expect(400);
    });

    it('allows 20 active keys; a revoked key frees a place', async () => {
      const keys = [];
      for (let i = 0; i < 20; i++) {
        keys.push(await createKey(`key ${i}`));
      }
      await http()
        .post('/api-keys')
        .set(adminAuth)
        .send({ name: 'one too many' })
        .expect(409);

      await http().delete(`/api-keys/${keys[0].id}`).set(adminAuth).expect(204);
      await createKey('fits now');
    });

    it('is only for company admins', async () => {
      const viewer = await login(app, acme.viewerEmail, PASSWORD);

      await http()
        .post('/api-keys')
        .set(bearer(viewer.accessToken))
        .send({ name: 'x' })
        .expect(403);
      await http().get('/api-keys').set(bearer(viewer.accessToken)).expect(403);
      await http().get('/api-keys').set(bearer(platformToken)).expect(403);
      await http().get('/api-keys').expect(401);
    });

    it('revokes a key: recorded on the row, idempotent, 404 for another company', async () => {
      const { id } = await createKey();
      const globexAdmin = await login(app, globex.adminEmail, PASSWORD);

      await http()
        .delete(`/api-keys/${id}`)
        .set(bearer(globexAdmin.accessToken))
        .expect(404);
      await http().delete(`/api-keys/${id}`).set(adminAuth).expect(204);
      await http().delete(`/api-keys/${id}`).set(adminAuth).expect(204);
      await http()
        .delete('/api-keys/00000000-0000-4000-8000-000000000000')
        .set(adminAuth)
        .expect(404);
      await http().delete('/api-keys/not-a-uuid').set(adminAuth).expect(400);

      const res = await http().get('/api-keys').set(adminAuth).expect(200);
      expect((res.body as ApiKeyBody[])[0]).toMatchObject({
        revokedBy: acme.adminId,
        revokedAt: expect.any(String) as string,
      });
    });
  });

  describe('GET /sdk/flags', () => {
    it('returns the key company active flags in SDK shape, sorted by key', async () => {
      const { key } = await createKey();
      await http()
        .post('/flags')
        .set(adminAuth)
        .send({
          key: 'zebra',
          enabled: true,
          rolloutType: 'COUNT',
          rolloutValue: 10,
          rules: [
            {
              attribute: 'country',
              value: 'IN',
              rolloutType: 'PERCENT',
              rolloutValue: 30,
            },
          ],
        })
        .expect(201);
      await http()
        .post('/flags')
        .set(adminAuth)
        .send({ key: 'alpha', description: 'internal note' })
        .expect(201);
      const globexAdmin = await login(app, globex.adminEmail, PASSWORD);
      await http()
        .post('/flags')
        .set(bearer(globexAdmin.accessToken))
        .send({ key: 'globex-only' })
        .expect(201);

      const res = await sdkFlags(key);

      expect(res.body).toEqual({
        flags: [
          {
            key: 'alpha',
            enabled: false,
            rolloutType: 'PERCENT',
            rolloutValue: 100,
            rules: [],
            version: 1,
          },
          {
            key: 'zebra',
            enabled: true,
            rolloutType: 'COUNT',
            rolloutValue: 10,
            rules: [
              {
                attribute: 'country',
                value: 'IN',
                rolloutType: 'PERCENT',
                rolloutValue: 30,
              },
            ],
            version: 1,
          },
        ],
      });
    });

    it('answers 304 to an unchanged ETag, and 200 with a new ETag after a change', async () => {
      const { key } = await createKey();
      await http()
        .post('/flags')
        .set(adminAuth)
        .send({ key: 'new-checkout' })
        .expect(201);

      const first = await sdkFlags(key);
      const etag = first.headers.etag as string;
      expect(etag).toBeTruthy();

      const same = await http()
        .get('/sdk/flags')
        .set('X-Api-Key', key)
        .set('If-None-Match', etag)
        .expect(304);
      expect(same.text).toBe('');

      await http()
        .put('/flags/new-checkout')
        .set(adminAuth)
        .send({
          expectedVersion: 1,
          enabled: true,
          rolloutType: 'PERCENT',
          rolloutValue: 50,
          rules: [],
        })
        .expect(200);

      const changed = await http()
        .get('/sdk/flags')
        .set('X-Api-Key', key)
        .set('If-None-Match', etag)
        .expect(200);
      expect(changed.headers.etag).not.toBe(etag);
      expect((changed.body as SdkFlagList).flags[0]).toMatchObject({
        enabled: true,
        version: 2,
      });
    });

    it('rejects a missing, malformed, unknown or revoked key with 401', async () => {
      const { id, key } = await createKey();

      await http().get('/sdk/flags').expect(401);
      await sdkFlags('not-a-key', 401);
      await sdkFlags(`tf_${'a'.repeat(43)}`, 401);

      await http().delete(`/api-keys/${id}`).set(adminAuth).expect(204);
      await sdkFlags(key, 401);
    });

    it('does not mix login tokens and API keys', async () => {
      const { key } = await createKey();

      await http().get('/sdk/flags').set(adminAuth).expect(401);
      await http().get('/flags').set('X-Api-Key', key).expect(401);
    });

    it('stops working when the company is deleted', async () => {
      const { key } = await createKey();
      await sdkFlags(key);

      await http()
        .delete(`/companies/${acme.companyId}`)
        .set(bearer(platformToken))
        .expect(204);

      await sdkFlags(key, 401);
    });
  });
  describe('POST /sdk/evaluate', () => {
    let key: string;

    interface Evaluation {
      flagKey: string;
      enabled: boolean;
    }

    async function createFlag(body: Record<string, unknown>, auth = adminAuth) {
      await http()
        .post('/flags')
        .set(auth)
        .send({ key: 'new-checkout', enabled: true, ...body })
        .expect(201);
    }

    function evaluate(
      userId: string,
      attributes?: Record<string, string>,
      status = 200,
      flagKey = 'new-checkout',
    ) {
      return http()
        .post('/sdk/evaluate')
        .set('X-Api-Key', key)
        .send({ flagKey, user: { id: userId, attributes } })
        .expect(status);
    }

    async function enabledFor(
      userId: string,
      attributes?: Record<string, string>,
    ): Promise<boolean> {
      return ((await evaluate(userId, attributes)).body as Evaluation).enabled;
    }

    async function placesTaken(pool: string): Promise<number> {
      const rows: { n: string }[] = await app
        .get(DataSource)
        .query(
          'SELECT count(*) AS n FROM flag_assignment WHERE company_id = $1 AND pool = $2',
          [acme.companyId, pool],
        );
      return Number(rows[0].n);
    }

    async function waitForLockWaiters(gate: QueryRunner): Promise<void> {
      let last = -1;
      for (let stable = 0; stable < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        await gate.query('SELECT pg_stat_clear_snapshot()');
        const rows: { n: string }[] = await gate.query(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
        );
        const waiting = Number(rows[0].n);
        stable = waiting > 0 && waiting === last ? stable + 1 : 0;
        last = waiting;
      }
    }

    beforeEach(async () => {
      key = (await createKey()).key;
    });

    it('answers PERCENT flags from the bucket and a disabled flag with OFF', async () => {
      await createFlag({ rolloutType: 'PERCENT', rolloutValue: 100 });

      const res = await evaluate('user-1');
      expect(res.body).toEqual({ flagKey: 'new-checkout', enabled: true });

      await http()
        .put('/flags/new-checkout')
        .set(adminAuth)
        .send({
          expectedVersion: 1,
          enabled: false,
          rolloutType: 'PERCENT',
          rolloutValue: 100,
          rules: [],
        })
        .expect(200);
      expect(await enabledFor('user-1')).toBe(false);
    });

    it("applies the first matching rule's rollout", async () => {
      await createFlag({
        rolloutType: 'PERCENT',
        rolloutValue: 0,
        rules: [
          {
            attribute: 'plan',
            value: 'pro',
            rolloutType: 'PERCENT',
            rolloutValue: 100,
          },
        ],
      });

      expect(await enabledFor('user-1', { plan: 'pro' })).toBe(true);
      expect(await enabledFor('user-1', { plan: 'free' })).toBe(false);
      expect(await enabledFor('user-1')).toBe(false);
    });

    it('hands out COUNT places first come, first served and keeps them', async () => {
      await createFlag({ rolloutType: 'COUNT', rolloutValue: 2 });

      expect(await enabledFor('user-1')).toBe(true);
      expect(await enabledFor('user-2')).toBe(true);
      expect(await enabledFor('user-3')).toBe(false);
      expect(await enabledFor('user-1')).toBe(true);
      expect(await placesTaken('*')).toBe(2);
    });

    it('counts a COUNT rule in its own pool', async () => {
      await createFlag({
        rolloutType: 'COUNT',
        rolloutValue: 1,
        rules: [
          {
            attribute: 'plan',
            value: 'pro',
            rolloutType: 'COUNT',
            rolloutValue: 1,
          },
        ],
      });

      expect(await enabledFor('pro-1', { plan: 'pro' })).toBe(true);
      expect(await enabledFor('pro-2', { plan: 'pro' })).toBe(false);
      expect(await enabledFor('free-1')).toBe(true);
      expect(await placesTaken('plan=pro')).toBe(1);
      expect(await placesTaken('*')).toBe(1);
    });

    it('gives exactly the limit when 50 users claim at once', async () => {
      await createFlag({ rolloutType: 'COUNT', rolloutValue: 5 });
      const gate = app.get(DataSource).createQueryRunner();
      await gate.connect();
      await gate.startTransaction();
      await gate.query('LOCK TABLE flag_assignment IN SHARE MODE');

      const claims = Promise.all(
        Array.from({ length: 50 }, (_, i) => enabledFor(`racer-${i}`)),
      );
      await waitForLockWaiters(gate);
      await gate.commitTransaction();
      await gate.release();
      const results = await claims;

      expect(results.filter(Boolean)).toHaveLength(5);
      expect(await placesTaken('*')).toBe(5);
    }, 30_000);

    it('returns 404 for an unknown, deleted or other company flag', async () => {
      await evaluate('user-1', undefined, 404, 'no-such-flag');

      const globexAuth = bearer(
        (await login(app, globex.adminEmail, PASSWORD)).accessToken,
      );
      await createFlag(
        { rolloutType: 'PERCENT', rolloutValue: 100 },
        globexAuth,
      );
      await evaluate('user-1', undefined, 404);

      await createFlag({ rolloutType: 'PERCENT', rolloutValue: 100 });
      await http()
        .delete('/flags/new-checkout?expectedVersion=1')
        .set(adminAuth)
        .expect(204);
      await evaluate('user-1', undefined, 404);
    });

    it('rejects a bad body with 400 and a missing key with 401', async () => {
      await createFlag({ rolloutType: 'PERCENT', rolloutValue: 100 });
      const send = (body: unknown) =>
        http()
          .post('/sdk/evaluate')
          .set('X-Api-Key', key)
          .send(body as object);

      await send({ flagKey: 'new-checkout' }).expect(400);
      await send({ flagKey: 'new-checkout', user: { id: '' } }).expect(400);
      await send({
        flagKey: 'new-checkout',
        user: { id: 'u1', attributes: { plan: 3 } },
      }).expect(400);
      await send({
        flagKey: 'new-checkout',
        user: { id: 'u1' },
        companyId: globex.companyId,
      }).expect(400);

      await http()
        .post('/sdk/evaluate')
        .send({ flagKey: 'new-checkout', user: { id: 'u1' } })
        .expect(401);
      await http()
        .post('/sdk/evaluate')
        .set(adminAuth)
        .send({ flagKey: 'new-checkout', user: { id: 'u1' } })
        .expect(401);
    });
  });
});
