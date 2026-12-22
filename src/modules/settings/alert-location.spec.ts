import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { FIREBASE_FIRESTORE } from '@/infra/firebase/firebase.constants';
import { AppValidationPipe } from '@/common/pipes/app-validation.pipe';
import { AuthService } from '@/modules/auth/auth.service';
import { FirebaseAuthGuard } from '@/modules/auth/guards/firebase-auth.guard';
import { AlertLocationController } from './alert-location.controller';
import { AlertLocationService } from './alert-location.service';
import { UpdateAlertLocationDto } from './alert-location.dto';

type ProfileData = Record<string, unknown>;
type Ref = { id: string; get: () => Promise<{ data: () => ProfileData | undefined }> };

// Serialize callbacks like committed transactions. A second mutation reads the
// first one's committed revision, as Firestore does after a conflict retry.
class ProfileStore {
  profiles = new Map<string, ProfileData>();
  private queue = Promise.resolve();
  writes = jest.fn();

  collection = jest.fn((name: string) => {
    expect(name).toBe('profiles');
    return {
      doc: (id: string): Ref => ({
        id,
        get: async () => ({ data: () => this.profiles.get(id) }),
      }),
    };
  });

  runTransaction = async <T>(
    callback: (transaction: {
      get: (ref: Ref) => ReturnType<Ref['get']>;
      set: (ref: Ref, data: ProfileData, options: { merge: boolean }) => void;
    }) => Promise<T>,
  ): Promise<T> => {
    const result = this.queue.then(() =>
      callback({
        get: (ref) => ref.get(),
        set: (ref, data, options) => {
          expect(options).toEqual({ merge: true });
          this.writes(ref.id, data);
          this.profiles.set(ref.id, { ...this.profiles.get(ref.id), ...data });
        },
      }),
    );
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

describe('Alert location configuration', () => {
  let app: INestApplication<App>;
  let service: AlertLocationService;
  let store: ProfileStore;
  const auth = {
    verifyToken: jest.fn(),
    isDeletionScheduled: jest.fn().mockResolvedValue(false),
  } satisfies Pick<AuthService, 'verifyToken' | 'isDeletionScheduled'>;

  beforeEach(async () => {
    store = new ProfileStore();
    auth.verifyToken.mockImplementation(async (token: string) => {
      if (!['alice', 'bob'].includes(token)) throw new UnauthorizedException();
      return { uid: token, email_verified: true };
    });
    auth.isDeletionScheduled.mockResolvedValue(false);
    const module = await Test.createTestingModule({
      controllers: [AlertLocationController],
      providers: [
        AlertLocationService,
        { provide: FIREBASE_FIRESTORE, useValue: store },
        { provide: AuthService, useValue: auth },
      ],
    }).compile();
    service = module.get(AlertLocationService);
    app = module.createNestApplication();
    app.useGlobalGuards(new FirebaseAuthGuard(module.get(AuthService), module.get(Reflector)));
    app.useGlobalPipes(new AppValidationPipe());
    await app.init();
  });

  afterEach(async () => app.close());

  function patch(body: object, user = 'alice') {
    return request(app.getHttpServer())
      .patch('/settings/alert-location')
      .set('Authorization', `Bearer ${user}`)
      .send(body);
  }

  const enable = {
    action: 'enable',
    installationId: 'phone-a',
    expectedVersion: 0,
  } satisfies UpdateAlertLocationDto;

  it('defaults missing profiles/settings to disabled without writing', async () => {
    const result = await request(app.getHttpServer())
      .get('/settings/alert-location')
      .set('Authorization', 'Bearer alice')
      .expect(200);
    expect(result.body).toEqual({ enabled: false, designatedInstallationId: null, version: 0 });
    store.profiles.set('alice', { autoArchiveHours: 48 });
    expect(await service.getConfiguration('alice')).toEqual(result.body);
    expect(store.writes).not.toHaveBeenCalled();
  });

  it('requires authentication for reads and all actions; rejects deleted accounts', async () => {
    await request(app.getHttpServer()).get('/settings/alert-location').expect(401);
    for (const action of ['enable', 'disable', 'replace-phone']) {
      await request(app.getHttpServer())
        .patch('/settings/alert-location')
        .send({ ...enable, action })
        .expect(401);
    }
    await patch(enable, 'invalid').expect(401);
    auth.isDeletionScheduled.mockResolvedValue(true);
    await patch(enable).expect(403);
    expect(store.writes).not.toHaveBeenCalled();
  });

  it('enables without push registration and preserves unrelated profile fields', async () => {
    const existing = {
      autoArchiveHours: 48,
      personalInfo: { firstName: 'Alice' },
      vehicle: { brand: 'Honda' },
    };
    store.profiles.set('alice', existing);
    const result = await patch(enable).expect(200);
    expect(result.body).toEqual({ enabled: true, designatedInstallationId: 'phone-a', version: 1 });
    expect(store.profiles.get('alice')).toEqual({
      ...existing,
      alertLocationTracking: result.body,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).resolves.toEqual(
      result.body,
    );
  });

  it('scopes reads and mutations to the authenticated account', async () => {
    await patch(enable).expect(200);
    await patch({ ...enable, action: 'disable' }, 'bob').expect(200);
    expect((await service.getConfiguration('alice')).enabled).toBe(true);
    const bob = await request(app.getHttpServer())
      .get('/settings/alert-location')
      .set('Authorization', 'Bearer bob')
      .expect(200);
    expect(bob.body.designatedInstallationId).toBeNull();
    await expect(service.assertCaptureAuthorized('bob', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
    await patch({ ...enable, uid: 'bob' }).expect(400);
    await patch({ ...enable, alertLocationTracking: { enabled: true } }).expect(400);
  });

  it('requires explicit replacement and immediately supersedes the old phone', async () => {
    await patch(enable).expect(200);
    await patch({ ...enable, installationId: 'phone-b', expectedVersion: 1 }).expect(409);
    const replaced = await patch({
      ...enable,
      action: 'replace-phone',
      installationId: 'phone-b',
      expectedVersion: 1,
    }).expect(200);
    expect(replaced.body).toEqual({
      enabled: true,
      designatedInstallationId: 'phone-b',
      version: 2,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-b', 2)).resolves.toEqual(
      replaced.body,
    );
  });

  it('allows another phone to disable, retains designation, and rejects old sessions after re-enable', async () => {
    await patch(enable).expect(200);
    const disabled = await patch({
      action: 'disable',
      installationId: 'phone-b',
      expectedVersion: 1,
    }).expect(200);
    expect(disabled.body).toEqual({
      enabled: false,
      designatedInstallationId: 'phone-a',
      version: 2,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
    await patch({ ...enable, installationId: 'phone-b', expectedVersion: 2 }).expect(409);
    await patch({ ...enable, expectedVersion: 2 }).expect(200);
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 3)).resolves.toMatchObject({
      enabled: true,
    });
  });

  it('replaces designation while disabled without opting into tracking', async () => {
    const result = await patch({ ...enable, action: 'replace-phone' }).expect(200);
    expect(result.body).toEqual({
      enabled: false,
      designatedInstallationId: 'phone-a',
      version: 1,
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('returns current-version no-ops without writes but rejects stale no-ops', async () => {
    await patch(enable).expect(200);
    await patch({ ...enable, expectedVersion: 1 }).expect(200);
    expect(store.writes).toHaveBeenCalledTimes(1);
    await patch(enable).expect(409);
    expect(store.writes).toHaveBeenCalledTimes(1);
  });

  it('allows only the first concurrent replacement to commit', async () => {
    await service.updateConfiguration('alice', enable);
    const results = await Promise.allSettled(
      ['phone-b', 'phone-c'].map((installationId) =>
        service.updateConfiguration('alice', {
          action: 'replace-phone',
          installationId,
          expectedVersion: 1,
        }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await service.getConfiguration('alice')).toEqual({
      enabled: true,
      designatedInstallationId: 'phone-b',
      version: 2,
    });
  });

  it('does not cache capture authorization across external revocation', async () => {
    await service.updateConfiguration('alice', enable);
    await service.assertCaptureAuthorized('alice', 'phone-a', 1);
    store.profiles.set('alice', {
      alertLocationTracking: { enabled: false, designatedInstallationId: 'phone-a', version: 2 },
    });
    await expect(service.assertCaptureAuthorized('alice', 'phone-a', 1)).rejects.toMatchObject({
      status: 403,
    });
  });

  it.each([
    {},
    { ...enable, action: 'unknown' },
    { ...enable, expectedVersion: -1 },
    { ...enable, expectedVersion: 0.5 },
    { ...enable, expectedVersion: Number.MAX_SAFE_INTEGER },
    { ...enable, expectedVersion: false },
    { ...enable, expectedVersion: true },
    { ...enable, expectedVersion: '0' },
    { ...enable, expectedVersion: '' },
    { ...enable, expectedVersion: null },
    { ...enable, expectedVersion: [] },
    { ...enable, expectedVersion: {} },
    { ...enable, installationId: 123 },
    { ...enable, installationId: false },
    { ...enable, installationId: null },
    { ...enable, installationId: ['phone-a'] },
    { ...enable, installationId: {} },
    { ...enable, installationId: '' },
    { ...enable, installationId: '../other' },
    { ...enable, installationId: ' padded ' },
    { ...enable, installationId: 'x'.repeat(129) },
    { ...enable, enabled: true },
  ])('rejects invalid or unrestricted input %j', async (body) => {
    await patch(body).expect(400);
    expect(store.writes).not.toHaveBeenCalled();
  });
});
