import type { INestApplication } from '@nestjs/common';
import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Auth, DecodedIdToken } from 'firebase-admin/auth';
import request from 'supertest';
import type { App } from 'supertest/types';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { ResponseInterceptor } from '@/common/interceptors/response.interceptor';
import { AppValidationPipe } from '@/common/pipes/app-validation.pipe';
import type { EnvironmentVariables } from '@/config/env.validation';
import { ABLY_REST } from '@/infra/ably/ably.constants';
import { FIREBASE_AUTH, FIREBASE_FIRESTORE } from '@/infra/firebase/firebase.constants';
import { MailService } from '@/infra/mail/mail.service';
import { createThrottlerOptions } from '@/infra/throttler/throttler.config';
import { ProfileService } from '@/modules/profile/profile.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { FirebaseAuthGuard } from './guards/firebase-auth.guard';

const UID = 'original-google-uid';
const EMAIL = 'rider@example.org';
const ANY_STRING: unknown = expect.any(String);

// Decoded claims are synthetic. The SDK boundary is mocked, not the guard or
// AuthService; these tests do not establish real-project token acceptance.
function claims(provider = 'google.com'): DecodedIdToken {
  return {
    aud: 'fixture-project',
    iss: 'https://securetoken.google.com/fixture-project',
    sub: UID,
    uid: UID,
    iat: 1_800_000_000,
    exp: 1_800_003_600,
    auth_time: 1_800_000_000,
    email: EMAIL,
    email_verified: true,
    firebase: {
      identities: { 'google.com': ['fixture-google-subject'], email: [EMAIL] },
      sign_in_provider: provider,
    },
  };
}

describe('Authenticated account preflight HTTP contract', () => {
  let app: INestApplication<App>;
  const firebase = {
    verifyIdToken: jest.fn<ReturnType<Auth['verifyIdToken']>, Parameters<Auth['verifyIdToken']>>(),
    getUser: jest.fn<ReturnType<Auth['getUser']>, Parameters<Auth['getUser']>>(),
    updateUser: jest.fn<ReturnType<Auth['updateUser']>, Parameters<Auth['updateUser']>>(),
  } satisfies Pick<Auth, 'verifyIdToken' | 'getUser' | 'updateUser'>;
  const profileGet = jest.fn();
  const profileDoc = jest.fn((uid: string) => {
    if (uid !== UID) throw new Error('Preflight must use token-derived identity');
    return { get: profileGet };
  });
  const firestore = {
    collection: jest.fn((name: string) => {
      if (name !== 'profiles') throw new Error('Preflight only reads lifecycle state');
      return { doc: profileDoc };
    }),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    firebase.verifyIdToken.mockResolvedValue(claims());
    firebase.getUser.mockRejectedValue(new Error('Preflight must not fetch an Admin user'));
    profileGet.mockResolvedValue({ exists: true, data: () => ({ email: 'stale@example.org' }) });
    profileDoc.mockImplementation((uid: string) => {
      if (uid !== UID) throw new Error('Preflight must use token-derived identity');
      return { get: profileGet };
    });
    firestore.collection.mockImplementation((name: string) => {
      if (name !== 'profiles') throw new Error('Preflight only reads lifecycle state');
      return { doc: profileDoc };
    });
    const config = new ConfigService<EnvironmentVariables, true>({
      API_VERSION: '1',
      THROTTLE_TTL: 60_000,
      THROTTLE_LIMIT: 2,
    });
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(createThrottlerOptions(config))],
      controllers: [AuthController],
      providers: [
        AuthService,
        { provide: ConfigService, useValue: config },
        { provide: FIREBASE_AUTH, useValue: firebase },
        { provide: FIREBASE_FIRESTORE, useValue: firestore },
        { provide: ABLY_REST, useValue: {} },
        { provide: MailService, useValue: {} },
        { provide: ProfileService, useValue: {} },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: FirebaseAuthGuard },
        { provide: APP_PIPE, useClass: AppValidationPipe },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: config.get('API_VERSION', { infer: true }),
    });
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    expect(firebase.getUser).not.toHaveBeenCalled();
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });

  const preflight = () =>
    request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', 'Bearer fixture-token');

  function expectError(body: unknown, statusCode: number, message: string) {
    expect(body).toEqual({ success: false, message, statusCode, timestamp: ANY_STRING });
  }

  it('returns the same original UID for accepted Google and password sign-in claims', async () => {
    for (const provider of ['google.com', 'password']) {
      firebase.verifyIdToken.mockResolvedValueOnce(claims(provider));
      const response = await preflight().expect(200);
      expect(response.body).toEqual({
        success: true,
        message: 'User profile retrieved successfully',
        data: { uid: UID, email: EMAIL, emailVerified: true },
        timestamp: ANY_STRING,
      });
      expect(Number.isNaN(Date.parse((response.body as { timestamp: string }).timestamp))).toBe(
        false,
      );
    }
    expect(firebase.verifyIdToken.mock.calls).toEqual([
      ['fixture-token', false],
      ['fixture-token', false],
    ]);
    expect(profileDoc.mock.calls).toEqual([[UID], [UID]]);
    expect(profileGet).toHaveBeenCalledTimes(2);
  });

  it('returns optional name and picture from claims, without leaking other claims', async () => {
    firebase.verifyIdToken.mockResolvedValue({
      ...claims(),
      name: 'Claim Rider',
      picture: 'https://example.org/rider.png',
      privateFixtureClaim: 'must-not-appear',
    });
    const response = await preflight().expect(200);
    expect(response.body).toMatchObject({
      data: {
        uid: UID,
        email: EMAIL,
        emailVerified: true,
        name: 'Claim Rider',
        picture: 'https://example.org/rider.png',
      },
    });
    expect(Object.keys((response.body as { data: object }).data).sort()).toEqual(
      ['uid', 'email', 'emailVerified', 'name', 'picture'].sort(),
    );
  });

  it('ignores query, header and body identity instead of selecting another account', async () => {
    const response = await preflight()
      .query({ uid: 'another-uid', email: 'another@example.org' })
      .set('x-user-id', 'another-uid')
      .send({ uid: 'another-uid', email: 'another@example.org', emailVerified: false })
      .expect(200);
    expect(response.body).toMatchObject({ data: { uid: UID, email: EMAIL, emailVerified: true } });
    expect(profileDoc).toHaveBeenCalledTimes(1);
    expect(profileDoc).toHaveBeenCalledWith(UID);
    expect(firebase.verifyIdToken).toHaveBeenCalledWith('fixture-token', false);
  });

  it.each([undefined, 'Basic fixture', 'bearer fixture', 'Bearer'])(
    'rejects missing or malformed bearer header %# before any provider or lifecycle read',
    async (authorization) => {
      const call = request(app.getHttpServer()).get('/v1/auth/me');
      if (authorization !== undefined) call.set('Authorization', authorization);
      const response = await call.expect(401);
      expectError(response.body, 401, 'Missing bearer token');
      expect(firebase.verifyIdToken).not.toHaveBeenCalled();
      expect(firestore.collection).not.toHaveBeenCalled();
    },
  );

  it.each([
    'auth/argument-error',
    'auth/invalid-id-token',
    'auth/id-token-expired',
    'auth/id-token-revoked',
    'auth/user-disabled',
    'auth/user-not-found',
  ])('maps SDK rejection %s to generic 401 without reading lifecycle state', async (code) => {
    firebase.verifyIdToken.mockRejectedValue(
      Object.assign(new Error('Fixture SDK detail must not be exposed'), { code }),
    );
    const response = await preflight().expect(401);
    expectError(response.body, 401, 'Invalid token');
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it.each([false, undefined])('rejects an unverified email claim %# with 401', async (verified) => {
    const token = claims();
    if (verified === undefined) delete token.email_verified;
    else token.email_verified = verified;
    firebase.verifyIdToken.mockResolvedValue(token);
    const response = await preflight().expect(401);
    expectError(response.body, 401, 'Email verification required');
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it.each([
    new Date('2030-01-01T00:00:00Z'),
    { toDate: () => new Date('2030-01-01T00:00:00Z') },
    '2030-01-01T00:00:00Z',
    new Date('2020-01-01T00:00:00Z'),
  ])('rejects scheduled deletion %# with 403 using the real lifecycle service', async (date) => {
    profileGet.mockResolvedValue({ exists: true, data: () => ({ deletionScheduledAt: date }) });
    const response = await preflight().expect(403);
    expectError(response.body, 403, 'Account is scheduled for deletion');
    expect(profileDoc).toHaveBeenCalledWith(UID);
    expect(profileGet).toHaveBeenCalledTimes(1);
  });

  it('accepts an absent profile without creating one', async () => {
    profileGet.mockResolvedValue({ exists: false, data: () => undefined });
    const response = await preflight().expect(200);
    expect(response.body).toMatchObject({ data: { uid: UID, email: EMAIL } });
    expect(profileGet).toHaveBeenCalledTimes(1);
  });

  it('checks lifecycle state again on the next request rather than caching preflight success', async () => {
    await preflight().expect(200);
    profileGet.mockResolvedValue({
      exists: true,
      data: () => ({ deletionScheduledAt: new Date('2030-01-01T00:00:00Z') }),
    });
    await preflight().expect(403);
    expect(profileGet).toHaveBeenCalledTimes(2);
  });

  it('uses the global IP throttle across accepted Google and password tokens', async () => {
    firebase.verifyIdToken.mockResolvedValueOnce(claims('google.com'));
    await preflight().expect(200);
    firebase.verifyIdToken.mockResolvedValueOnce(claims('password'));
    await preflight().expect(200);
    const response = await preflight().expect(429);
    expectError(response.body, 429, 'Too many requests, please try again later.');
    expect(response.headers['retry-after']).toBeDefined();
    expect(firebase.verifyIdToken).toHaveBeenCalledTimes(2);
    expect(profileGet).toHaveBeenCalledTimes(2);
  });

  it('counts unauthenticated requests toward the same global route limit', async () => {
    await request(app.getHttpServer()).get('/v1/auth/me').expect(401);
    await request(app.getHttpServer()).get('/v1/auth/me').expect(401);
    await preflight().expect(429);
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it('mounts the versioned GET route, with no unversioned or POST alias', async () => {
    await request(app.getHttpServer()).get('/auth/me').expect(404);
    await request(app.getHttpServer()).post('/v1/auth/me').expect(404);
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
  });
});
