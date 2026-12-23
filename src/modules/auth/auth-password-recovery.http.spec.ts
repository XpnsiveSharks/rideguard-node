import type { INestApplication } from '@nestjs/common';
import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Auth } from 'firebase-admin/auth';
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

const EMAIL = 'recovery.fixture@gmail.com';
const MESSAGE = 'If an account exists, a password reset email has been sent.';
const ANY_STRING: unknown = expect.any(String);

// Real HTTP/controller/service pipeline, synthetic provider responses only.
// No real email delivery, Firebase account or reset action is exercised.
describe('Password recovery HTTP contract', () => {
  let app: INestApplication<App>;
  let service: AuthService;
  let fetchMock: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
  const firebase = {
    verifyIdToken: jest.fn<ReturnType<Auth['verifyIdToken']>, Parameters<Auth['verifyIdToken']>>(),
  } satisfies Pick<Auth, 'verifyIdToken'>;
  const firestore = { collection: jest.fn() };
  const mail = {
    sendVerificationCode: jest.fn<
      ReturnType<MailService['sendVerificationCode']>,
      Parameters<MailService['sendVerificationCode']>
    >(),
  } satisfies Pick<MailService, 'sendVerificationCode'>;

  beforeEach(async () => {
    jest.clearAllMocks();
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ email: EMAIL }), { status: 200 })),
      );
    const config = new ConfigService<EnvironmentVariables, true>({
      API_VERSION: '1',
      FIREBASE_AUTH_API_BASE_URL: 'https://fixture.invalid/v1',
      FIREBASE_WEB_API_KEY: 'synthetic key',
      THROTTLE_LIMIT: 2,
      THROTTLE_TTL: 60_000,
    });
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(createThrottlerOptions(config))],
      controllers: [AuthController],
      providers: [
        AuthService,
        { provide: ConfigService, useValue: config },
        { provide: FIREBASE_AUTH, useValue: firebase },
        { provide: FIREBASE_FIRESTORE, useValue: firestore },
        { provide: MailService, useValue: mail },
        { provide: ABLY_REST, useValue: {} },
        { provide: ProfileService, useValue: {} },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: FirebaseAuthGuard },
        { provide: APP_PIPE, useClass: AppValidationPipe },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
      ],
    }).compile();
    service = module.get(AuthService);
    app = module.createNestApplication<INestApplication<App>>();
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useLogger(false);
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  const post = (body: object = { email: EMAIL }) =>
    request(app.getHttpServer()).post('/v1/auth/forgot-password').send(body);
  function success(body: unknown) {
    expect(body).toEqual({
      success: true,
      message: 'Request completed successfully',
      data: { message: MESSAGE },
      timestamp: ANY_STRING,
    });
  }
  function error(body: unknown, statusCode: number, message: string) {
    expect(body).toEqual({ success: false, message, statusCode, timestamp: ANY_STRING });
  }

  it('requests Firebase recovery publicly with only the normalized email and action type', async () => {
    success((await post({ email: 'Recovery.Fixture@GMAIL.COM' }).expect(200)).body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://fixture.invalid/v1/accounts:sendOobCode?key=synthetic%20key',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: EMAIL }),
      },
    );
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
    expect(firestore.collection).not.toHaveBeenCalled();
    expect(mail.sendVerificationCode).not.toHaveBeenCalled();
  });

  it('uses the identical generic result for accepted delivery and EMAIL_NOT_FOUND', async () => {
    const accepted = await post().expect(200);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'EMAIL_NOT_FOUND' } }), { status: 400 }),
    );
    const missing = await post().expect(200);
    success(accepted.body);
    success(missing.body);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not require or verify an optional bearer token on this public route', async () => {
    success((await post().set('Authorization', 'Bearer synthetic-invalid-token').expect(200)).body);
    expect(firebase.verifyIdToken).not.toHaveBeenCalled();
  });

  it.each([
    ['missing email', {}],
    ['null', { email: null }],
    ['empty', { email: '' }],
    ['malformed', { email: 'not-an-email' }],
    ['non-Gmail linked account', { email: 'rider@example.org' }],
    ['Googlemail alias domain', { email: 'rider@googlemail.com' }],
    ['lookalike domain', { email: 'rider@gmail.com.example.org' }],
    ['whitespace', { email: ` ${EMAIL} ` }],
    ['array', { email: [EMAIL] }],
    ['number', { email: 123 }],
    ['extra field', { email: EMAIL, uid: 'other-account' }],
  ])('rejects %s at HTTP validation without a provider call', async (_label, body) => {
    const response = await post(body).expect(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Validation failed',
      statusCode: 400,
      timestamp: ANY_STRING,
    });
    const result = response.body as { fields: Record<string, string> };
    expect(Object.keys(result.fields)).toContain('uid' in body ? 'uid' : 'email');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares the three-attempt service window across case variants of the same email', async () => {
    for (const email of [EMAIL, EMAIL.toUpperCase(), 'Recovery.Fixture@gmail.com']) {
      success((await post({ email }).expect(200)).body);
    }
    error(
      (await post().expect(429)).body,
      429,
      'Too many password reset requests. Try again later.',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    success((await post({ email: 'another.fixture@gmail.com' }).expect(200)).body);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('trims and lowercases service keys, retaining attempts until exactly 60 seconds', async () => {
    // Direct service calls isolate the rolling email window from the IP bucket.
    const now = jest.spyOn(Date, 'now').mockReturnValue(100_000);
    for (const email of [EMAIL, ` ${EMAIL.toUpperCase()} `, EMAIL]) {
      await expect(service.forgotPassword({ email })).resolves.toEqual({ message: MESSAGE });
    }
    now.mockReturnValue(159_999);
    await expect(service.forgotPassword({ email: EMAIL })).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    now.mockReturnValue(160_000);
    await expect(service.forgotPassword({ email: EMAIL })).resolves.toEqual({ message: MESSAGE });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('counts EMAIL_NOT_FOUND results in the per-email attempt limit', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'EMAIL_NOT_FOUND' } }), { status: 400 }),
      ),
    );
    for (let i = 0; i < 3; i++) success((await post().expect(200)).body);
    await post().expect(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('expires individual service attempts in a rolling window rather than resetting a fixed bucket', async () => {
    const now = jest.spyOn(Date, 'now');
    for (const timestamp of [100_000, 120_000, 140_000, 160_000]) {
      now.mockReturnValue(timestamp);
      await expect(service.forgotPassword({ email: EMAIL })).resolves.toEqual({ message: MESSAGE });
    }
    now.mockReturnValue(160_001);
    await expect(service.forgotPassword({ email: EMAIL })).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    now.mockReturnValue(180_000);
    await expect(service.forgotPassword({ email: EMAIL })).resolves.toEqual({ message: MESSAGE });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each(['provider rejection', 'transport rejection', 'malformed provider error'])(
    'returns Nest generic 500 for %s and counts failed attempts',
    async (failure) => {
      if (failure === 'transport rejection') {
        fetchMock.mockRejectedValue(new Error('Synthetic transport failure'));
      } else {
        fetchMock.mockImplementation(() =>
          Promise.resolve(
            new Response(
              failure === 'provider rejection'
                ? JSON.stringify({ error: { message: 'OPERATION_NOT_ALLOWED' } })
                : 'not-json',
              { status: 503 },
            ),
          ),
        );
      }
      for (let i = 0; i < 3; i++) {
        const response = await post().expect(500);
        expect(response.body).toEqual({ statusCode: 500, message: 'Internal server error' });
      }
      error(
        (await post().expect(429)).body,
        429,
        'Too many password reset requests. Try again later.',
      );
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it('preserves success when an accepted provider response has no parseable JSON body', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    success((await post().expect(200)).body);
  });

  it('allows five requests per IP despite global fallback two, rejecting the sixth before Firebase', async () => {
    for (let i = 0; i < 5; i++) {
      success((await post({ email: `fixture${i}@gmail.com` }).expect(200)).body);
    }
    const response = await post({ email: 'sixth.fixture@gmail.com' }).expect(429);
    error(response.body, 429, 'Too many requests, please try again later.');
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // A non-overridden handler still uses the configured global fallback.
    for (let i = 0; i < 2; i++) {
      await request(app.getHttpServer()).get('/v1/auth/me').expect(401);
    }
    await request(app.getHttpServer()).get('/v1/auth/me').expect(429);
  });

  it('counts validation rejections toward the route IP bucket', async () => {
    for (let i = 0; i < 5; i++) await post({ email: 'invalid' }).expect(400);
    await post().expect(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exposes only the versioned POST route for recovery', async () => {
    await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ email: EMAIL })
      .expect(404);
    await request(app.getHttpServer()).get('/v1/auth/forgot-password').expect(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
