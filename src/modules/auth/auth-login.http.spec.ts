import type { INestApplication } from '@nestjs/common';
import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Auth, UserRecord } from 'firebase-admin/auth';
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

// Synthetic pre-linked identity; no Firebase project or real credentials are used.
const UID = 'original-google-uid';
const EMAIL = 'rider@example.org';
const PASSWORD = '  FixturePäss1\t';
const GENERIC_ERROR = 'Invalid username/email or password.';
const ANY_STRING: unknown = expect.any(String);

function linkedUser(email = EMAIL, emailVerified = true): UserRecord {
  return {
    uid: UID,
    email,
    emailVerified,
    disabled: false,
    metadata: {
      creationTime: 'Mon, 01 Jan 2024 00:00:00 GMT',
      lastSignInTime: 'Mon, 01 Jan 2024 00:00:00 GMT',
      toJSON: () => ({}),
    },
    providerData: [
      {
        providerId: 'google.com',
        uid: 'original-google-subject',
        email,
        displayName: 'Rider',
        photoURL: '',
        phoneNumber: '',
        toJSON: () => ({}),
      },
      {
        providerId: 'password',
        uid: email,
        email,
        displayName: 'Rider',
        photoURL: '',
        phoneNumber: '',
        toJSON: () => ({}),
      },
    ],
    toJSON: () => ({}),
  };
}

describe('Linked-account login HTTP contract', () => {
  let app: INestApplication<App>;
  let fetchMock: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
  const firebase = {
    getUser: jest.fn<ReturnType<Auth['getUser']>, Parameters<Auth['getUser']>>(),
    verifyIdToken: jest.fn<ReturnType<Auth['verifyIdToken']>, Parameters<Auth['verifyIdToken']>>(),
    createUser: jest.fn<ReturnType<Auth['createUser']>, Parameters<Auth['createUser']>>(),
    updateUser: jest.fn<ReturnType<Auth['updateUser']>, Parameters<Auth['updateUser']>>(),
  } satisfies Pick<Auth, 'getUser' | 'verifyIdToken' | 'createUser' | 'updateUser'>;
  const usernameGet = jest.fn();
  const usernameDoc = jest.fn(() => ({ get: usernameGet }));
  // Only an existing username read is allowed. Any profile, registration,
  // onboarding, MPIN, device, alert or other persistence access fails closed.
  const firestore = {
    collection: jest.fn((name: string) => {
      if (name !== 'usernames') throw new Error('Login must not access account records');
      return { doc: usernameDoc };
    }),
    runTransaction: jest.fn(() => {
      throw new Error('Login must not write records');
    }),
  };

  function providerResponse(body: unknown, status = 200) {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    firebase.getUser.mockResolvedValue(linkedUser());
    usernameGet.mockResolvedValue({ exists: true, data: () => ({ uid: UID, email: EMAIL }) });
    fetchMock = jest.spyOn(global, 'fetch');
    providerResponse({
      localId: UID,
      email: EMAIL,
      idToken: 'synthetic-id-token',
      refreshToken: 'synthetic-refresh-token',
    });
    const config = new ConfigService<EnvironmentVariables, true>({
      API_VERSION: '1',
      FIREBASE_AUTH_API_BASE_URL: 'https://fixture.invalid/v1',
      FIREBASE_WEB_API_KEY: 'fixture-web-key',
      THROTTLE_TTL: 60_000,
      // Deliberately lower than login's route override to prove precedence.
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
        // These collaborators have no role in login; unexpected use must fail.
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
    fetchMock?.mockRestore();
    expect(firebase.createUser).not.toHaveBeenCalled();
    expect(firebase.updateUser).not.toHaveBeenCalled();
    expect(firestore.runTransaction).not.toHaveBeenCalled();
  });

  const login = (body: object) => request(app.getHttpServer()).post('/v1/auth/login').send(body);

  it('returns the original non-Gmail identity, preserving password characters and exposing no session', async () => {
    const response = await login({
      identifier: '  RIDER@EXAMPLE.ORG\t',
      password: PASSWORD,
    }).expect(200);
    expect(response.body).toEqual({
      success: true,
      message: 'Request completed successfully',
      data: { uid: UID, email: EMAIL },
      timestamp: ANY_STRING,
    });
    expect(Number.isNaN(Date.parse((response.body as { timestamp: string }).timestamp))).toBe(
      false,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://fixture.invalid/v1/accounts:signInWithPassword?key=fixture-web-key',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
      },
    );
    expect(firebase.getUser).toHaveBeenCalledWith(UID);
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
    expect(firebase.createUser).not.toHaveBeenCalled();
    expect(firebase.updateUser).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
    expect(firestore.runTransaction).not.toHaveBeenCalled();
  });

  it('also returns the original Gmail identity', async () => {
    firebase.getUser.mockResolvedValue(linkedUser('rider@gmail.com'));
    providerResponse({ localId: UID, email: 'rider@gmail.com' });
    const response = await login({ identifier: 'RIDER@GMAIL.COM', password: PASSWORD }).expect(200);
    expect(response.body).toMatchObject({ data: { uid: UID, email: 'rider@gmail.com' } });
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it('returns the provider email instead of echoing the submitted email', async () => {
    providerResponse({ localId: UID, email: 'canonical@example.org' });
    firebase.getUser.mockResolvedValue(linkedUser('canonical@example.org'));
    const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(200);
    expect(response.body).toMatchObject({ data: { uid: UID, email: 'canonical@example.org' } });
  });

  it('uses only the existing normalized username mapping without creating or resetting account records', async () => {
    const response = await login({ identifier: '  Existing.RIDER\t', password: PASSWORD }).expect(
      200,
    );
    expect(response.body).toMatchObject({ data: { uid: UID, email: EMAIL } });
    expect(firestore.collection).toHaveBeenCalledTimes(1);
    expect(firestore.collection).toHaveBeenCalledWith('usernames');
    expect(usernameDoc).toHaveBeenCalledWith('existing.rider');
    expect(usernameGet).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
      }),
    );
    expect(firebase.getUser).toHaveBeenCalledWith(UID);
  });

  it.each([
    ['missing mapping', undefined],
    ['mapping without an email', { uid: UID }],
    ['mapping with a non-string email', { uid: UID, email: 123 }],
  ])('returns generic 401 for %s without calling Firebase', async (_name, mapping) => {
    usernameGet.mockResolvedValue({ exists: !!mapping, data: () => mapping });
    const response = await login({ identifier: 'unknown.rider', password: PASSWORD }).expect(401);
    expect(response.body).toEqual({
      success: false,
      message: GENERIC_ERROR,
      statusCode: 401,
      timestamp: ANY_STRING,
    });
    expect(usernameDoc).toHaveBeenCalledWith('unknown.rider');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(firebase.getUser).not.toHaveBeenCalled();
  });

  it.each([
    'INVALID_PASSWORD',
    'EMAIL_NOT_FOUND',
    'INVALID_LOGIN_CREDENTIALS',
    'USER_DISABLED',
    'OPERATION_NOT_ALLOWED',
  ])('hides Firebase %s behind the same generic 401', async (message) => {
    providerResponse({ error: { message } }, 400);
    const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(401);
    expect(response.body).toEqual({
      success: false,
      message: GENERIC_ERROR,
      statusCode: 401,
      timestamp: ANY_STRING,
    });
    expect(firebase.getUser).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it.each([null, {}, { email: EMAIL }, { localId: UID }])(
    'rejects incomplete provider success payload %# with generic 401',
    async (body) => {
      providerResponse(body);
      const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(401);
      expect(response.body).toMatchObject({ message: GENERIC_ERROR });
      expect(firebase.getUser).not.toHaveBeenCalled();
    },
  );

  it('returns generic 401 when the provider body is not JSON', async () => {
    fetchMock.mockResolvedValue(new Response('not-json', { status: 400 }));
    const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(401);
    expect(response.body).toMatchObject({ message: GENERIC_ERROR });
    expect(firebase.getUser).not.toHaveBeenCalled();
  });

  it('returns ACCOUNT_UNVERIFIED details only after credentials succeed', async () => {
    firebase.getUser.mockResolvedValue(linkedUser(EMAIL, false));
    const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(403);
    expect(response.body).toEqual({
      success: false,
      message: 'Account email is not verified.',
      statusCode: 403,
      timestamp: ANY_STRING,
      code: 'ACCOUNT_UNVERIFIED',
      email: EMAIL,
      uid: UID,
      emailVerified: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(firebase.getUser).toHaveBeenCalledWith(UID);
    expect(firestore.collection).not.toHaveBeenCalled();
  });

  it.each([
    [{ password: PASSWORD }, 'identifier'],
    [{ identifier: EMAIL }, 'password'],
    [{ identifier: null, password: PASSWORD }, 'identifier'],
    [{ identifier: EMAIL, password: null }, 'password'],
    [{ identifier: [], password: PASSWORD }, 'identifier'],
    [{ identifier: EMAIL, password: [] }, 'password'],
    [{ identifier: EMAIL, password: PASSWORD, uid: 'different-uid' }, 'uid'],
  ])(
    'rejects malformed body %# through AppValidationPipe before provider or database access',
    async (body, field) => {
      const response = await login(body).expect(400);
      expect(response.body).toEqual({
        success: false,
        message: 'Validation failed',
        statusCode: 400,
        timestamp: ANY_STRING,
        fields: { [field]: ANY_STRING },
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(firebase.getUser).not.toHaveBeenCalled();
      expect(firestore.collection).not.toHaveBeenCalled();
    },
  );

  it.each([
    [12345678, '12345678'],
    [true, 'true'],
    [{}, '[object Object]'],
  ])(
    'preserves existing password conversion for JSON value %# before credential verification',
    async (password, forwarded) => {
      providerResponse({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, 400);
      await login({ identifier: EMAIL, password }).expect(401);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ email: EMAIL, password: forwarded, returnSecureToken: true }),
        }),
      );
    },
  );

  it.each([
    [123, '123'],
    [true, 'true'],
    [{}, '[object object]'],
  ])(
    'preserves identifier conversion for JSON value %# without bypassing username resolution',
    async (identifier, normalized) => {
      usernameGet.mockResolvedValue({ exists: false, data: () => undefined });
      await login({ identifier, password: PASSWORD }).expect(401);
      expect(usernameDoc).toHaveBeenCalledWith(normalized);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('mounts only the versioned POST login route', async () => {
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ identifier: EMAIL, password: PASSWORD })
      .expect(404);
    await request(app.getHttpServer()).get('/v1/auth/login').expect(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards an empty password to credential verification without adding login strength rules', async () => {
    providerResponse({ error: { message: 'INVALID_PASSWORD' } }, 400);
    await login({ identifier: EMAIL, password: '' }).expect(401);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ email: EMAIL, password: '', returnSecureToken: true }),
      }),
    );
  });

  it('resolves an empty normalized identifier without creating a username', async () => {
    usernameGet.mockResolvedValue({ exists: false, data: () => undefined });
    await login({ identifier: ' \t', password: PASSWORD }).expect(401);
    expect(usernameDoc).toHaveBeenCalledWith('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows ten login requests per IP and blocks the eleventh before calling Firebase', async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      await login({ identifier: EMAIL, password: PASSWORD }).expect(200);
    }
    const response = await login({ identifier: EMAIL, password: PASSWORD }).expect(429);
    expect(response.body).toEqual({
      success: false,
      message: 'Too many requests, please try again later.',
      statusCode: 429,
      timestamp: ANY_STRING,
    });
    expect(response.headers['retry-after']).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('counts rejected credentials toward the login route limit', async () => {
    providerResponse({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, 400);
    for (let attempt = 0; attempt < 10; attempt++) {
      await login({ identifier: EMAIL, password: PASSWORD }).expect(401);
    }
    await login({ identifier: EMAIL, password: PASSWORD }).expect(429);
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('keeps the global fallback on undecorated routes and a separate login bucket', async () => {
    // /me has no route override: the configured fixture limit of two applies.
    await request(app.getHttpServer()).get('/v1/auth/me').expect(401);
    await request(app.getHttpServer()).get('/v1/auth/me').expect(401);
    await request(app.getHttpServer()).get('/v1/auth/me').expect(429);
    await login({ identifier: EMAIL, password: PASSWORD }).expect(200);
    // Public login does not run bearer verification or lifecycle/profile reads.
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
  });
});
