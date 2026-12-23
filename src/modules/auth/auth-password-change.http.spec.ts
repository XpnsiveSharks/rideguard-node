import type { INestApplication } from '@nestjs/common';
import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Auth, DecodedIdToken, UserRecord } from 'firebase-admin/auth';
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

const UID = 'linked-google-uid';
const EMAIL = 'rider@example.org';
const OLD = '  OldPäss1\t';
const NEW = '\tNewPäss2  ';
const ANY_STRING: unknown = expect.any(String);
const ANY_OBJECT: unknown = expect.any(Object);
function jsonBody(body: unknown): unknown {
  if (typeof body !== 'string') throw new Error('Expected JSON string request body');
  return JSON.parse(body) as unknown;
}
type CodeRecord = {
  codeHash: string;
  purpose: string;
  attempts: number;
  expiresAt: Date;
  createdAt: Date;
  lastSentAt: Date | null;
  consumedAt: Date | null;
};

// Stateful SDK/persistence doubles exercise the real HTTP/controller/service
// journey. They do not establish live Firebase linking, mail or concurrency.
describe('Complete password-change HTTP contract', () => {
  let app: INestApplication<App>;
  let fetchMock: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
  let password: string;
  let records: Map<string, CodeRecord>;
  let scheduled: boolean;
  let uid: string;
  let events: string[];
  const firebase = {
    verifyIdToken: jest.fn<ReturnType<Auth['verifyIdToken']>, Parameters<Auth['verifyIdToken']>>(),
    getUser: jest.fn<ReturnType<Auth['getUser']>, Parameters<Auth['getUser']>>(),
    updateUser: jest.fn<ReturnType<Auth['updateUser']>, Parameters<Auth['updateUser']>>(),
    revokeRefreshTokens: jest.fn<
      ReturnType<Auth['revokeRefreshTokens']>,
      Parameters<Auth['revokeRefreshTokens']>
    >(),
  } satisfies Pick<Auth, 'verifyIdToken' | 'getUser' | 'updateUser' | 'revokeRefreshTokens'>;
  const mail = {
    sendVerificationCode: jest.fn<
      ReturnType<MailService['sendVerificationCode']>,
      Parameters<MailService['sendVerificationCode']>
    >(),
  } satisfies Pick<MailService, 'sendVerificationCode'>;
  const codeSet = jest.fn((id: string, data: Partial<CodeRecord>, merge: boolean) => {
    events.push(data.consumedAt ? 'consume' : 'store');
    const previous = merge ? records.get(id) : undefined;
    records.set(id, { ...previous, ...data } as CodeRecord);
    return Promise.resolve();
  });
  const codeDelete = jest.fn((id: string) => {
    events.push('delete');
    records.delete(id);
    return Promise.resolve();
  });
  const firestore = {
    collection: jest.fn((name: string) => ({
      doc: (id: string) => {
        if (name === 'profiles') {
          if (id !== uid) throw new Error('Wrong lifecycle identity');
          return {
            get: () =>
              Promise.resolve({
                exists: true,
                data: () => (scheduled ? { deletionScheduledAt: new Date() } : {}),
              }),
          };
        }
        if (name !== 'email_verification_codes') throw new Error('Unexpected account access');
        return {
          get: () => Promise.resolve({ exists: records.has(id), data: () => records.get(id) }),
          set: (data: Partial<CodeRecord>, options?: { merge: boolean }) =>
            codeSet(id, data, !!options?.merge),
          delete: () => codeDelete(id),
        };
      },
    })),
  };
  function user(): UserRecord {
    return {
      uid: UID,
      email: EMAIL,
      emailVerified: true,
      disabled: false,
      metadata: { creationTime: '', lastSignInTime: '', toJSON: () => ({}) },
      providerData: ['google.com', 'password'].map((providerId) => ({
        providerId,
        uid: providerId === 'password' ? EMAIL : 'google-subject',
        email: EMAIL,
        displayName: '',
        photoURL: '',
        phoneNumber: '',
        toJSON: () => ({}),
      })),
      toJSON: () => ({}),
    };
  }
  beforeEach(async () => {
    jest.clearAllMocks();
    records = new Map();
    password = OLD;
    uid = UID;
    scheduled = false;
    events = [];
    const claims: DecodedIdToken = {
      uid: UID,
      sub: UID,
      aud: 'fixture',
      iss: 'fixture',
      iat: 1,
      exp: 2,
      auth_time: 1,
      email: EMAIL,
      email_verified: true,
      firebase: {
        identities: { 'google.com': ['google-subject'], email: [EMAIL] },
        sign_in_provider: 'google.com',
      },
    };
    firebase.verifyIdToken.mockImplementation(() => Promise.resolve({ ...claims, uid }));
    firebase.getUser.mockImplementation((id) => {
      if (id !== UID) throw new Error('Unexpected Admin identity');
      return Promise.resolve(user());
    });
    firebase.updateUser.mockImplementation((id, properties) => {
      expect(id).toBe(UID);
      expect(Object.keys(properties)).toEqual(['password']);
      password = properties.password!;
      events.push('update');
      return Promise.resolve(user());
    });
    firebase.revokeRefreshTokens.mockImplementation((id) => {
      expect(id).toBe(UID);
      events.push('revoke');
      return Promise.resolve();
    });
    mail.sendVerificationCode.mockImplementation(() => {
      events.push('mail');
      return Promise.resolve();
    });
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation((_url, options) => {
      const input = jsonBody(options?.body) as { email: string; password: string };
      const accepted = input.email === EMAIL && input.password === password;
      return Promise.resolve(
        new Response(
          JSON.stringify(
            accepted ? { localId: UID, email: EMAIL } : { error: { message: 'INVALID_PASSWORD' } },
          ),
          { status: accepted ? 200 : 400 },
        ),
      );
    });
    const config = new ConfigService<EnvironmentVariables, true>({
      API_VERSION: '1',
      FIREBASE_AUTH_API_BASE_URL: 'https://fixture.invalid/v1',
      FIREBASE_WEB_API_KEY: 'fixture',
      VERIFICATION_CODE_PEPPER: 'synthetic-pepper',
      VERIFICATION_CODE_TTL_MINUTES: 10,
      VERIFICATION_RESEND_COOLDOWN_SECONDS: 60,
      VERIFICATION_CODE_MAX_ATTEMPTS: 5,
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
    app = module.createNestApplication<INestApplication<App>>();
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useLogger(false);
    await app.init();
  });
  afterEach(async () => {
    await app?.close();
    fetchMock?.mockRestore();
  });
  const post = (step: string, body: object) =>
    request(app.getHttpServer())
      .post(`/v1/auth/change-password/${step}`)
      .set('Authorization', 'Bearer synthetic')
      .send(body);
  const requestCode = () => post('request', { currentPassword: OLD });
  const sentCode = () => mail.sendVerificationCode.mock.calls.at(-1)![1];
  const confirm = (body: object = {}) =>
    post('confirm', { currentPassword: OLD, newPassword: NEW, code: sentCode(), ...body });
  function success(body: unknown, message: string) {
    expect(body).toEqual({
      success: true,
      message,
      data: { success: true },
      timestamp: ANY_STRING,
    });
  }
  function error(body: unknown, statusCode: number, message: string) {
    expect(body).toEqual({ success: false, message, statusCode, timestamp: ANY_STRING });
  }

  it('completes the linked-account journey, preserving passwords, UID and Google provider', async () => {
    const response = await requestCode().expect(200);
    success(response.body, 'Verification code sent');
    expect(mail.sendVerificationCode).toHaveBeenCalledWith(EMAIL, expect.stringMatching(/^\d{6}$/));
    const stored = records.get(UID)!;
    expect(stored).toMatchObject({ purpose: 'change_password', attempts: 0, consumedAt: null });
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(600_000);
    expect(stored.codeHash).not.toBe(sentCode());
    expect(stored.lastSentAt).toBeInstanceOf(Date);
    success((await confirm().expect(200)).body, 'Password changed successfully');
    expect(firebase.updateUser).toHaveBeenCalledWith(UID, { password: NEW });
    expect(events).toEqual(['store', 'mail', 'store', 'update', 'revoke', 'consume', 'delete']);
    expect(records.has(UID)).toBe(false);
    for (const call of fetchMock.mock.calls) {
      expect(jsonBody(call[1]?.body)).toEqual({
        email: EMAIL,
        password: OLD,
        returnSecureToken: true,
      });
    }
    const login = (value: string) =>
      request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: EMAIL, password: value });
    await login(OLD).expect(401);
    expect((await login(NEW).expect(200)).body).toMatchObject({ data: { uid: UID, email: EMAIL } });
    expect(
      (await firebase.getUser(UID)).providerData.map((provider) => provider.providerId),
    ).toEqual(['google.com', 'password']);
  });

  it('resends through request after cooldown and replaces the previous code record', async () => {
    await requestCode().expect(200);
    const previous = records.get(UID)!;
    previous.lastSentAt = new Date(Date.now() - 60_001);
    await requestCode().expect(200);
    expect(mail.sendVerificationCode).toHaveBeenCalledTimes(2);
    expect(codeDelete).toHaveBeenCalledWith(UID);
    expect(records.get(UID)).not.toBe(previous);
  });
  it('enforces cooldown after rechecking current credentials', async () => {
    await requestCode().expect(200);
    const response = await requestCode().expect(429);
    error(response.body, 429, 'Verification code was recently sent. Try again later.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mail.sendVerificationCode).toHaveBeenCalledTimes(1);
  });
  it.each(['request', 'confirm'])(
    'binds %s current-password verification to the token UID',
    async (step) => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ localId: 'different-uid' }), { status: 200 }),
      );
      const response = await post(step, {
        currentPassword: OLD,
        ...(step === 'confirm' ? { newPassword: NEW, code: '123456' } : {}),
      }).expect(401);
      error(response.body, 401, 'Invalid password.');
      expect(firebase.getUser).toHaveBeenCalledWith(UID);
      expect(mail.sendVerificationCode).not.toHaveBeenCalled();
      expect(firebase.updateUser).not.toHaveBeenCalled();
    },
  );
  it.each(['request', 'confirm'])('rejects wrong current password on %s', async (step) => {
    const response = await post(step, {
      currentPassword: 'WrongPass1',
      ...(step === 'confirm' ? { newPassword: NEW, code: '123456' } : {}),
    }).expect(401);
    error(response.body, 401, 'Invalid password.');
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });
  it.each(['request', 'confirm'])(
    'keeps %s behind the actual authentication and lifecycle guard',
    async (step) => {
      const body = {
        currentPassword: OLD,
        ...(step === 'confirm' ? { newPassword: NEW, code: '123456' } : {}),
      };
      await request(app.getHttpServer())
        .post(`/v1/auth/change-password/${step}`)
        .send(body)
        .expect(401);
      scheduled = true;
      error((await post(step, body).expect(403)).body, 403, 'Account is scheduled for deletion');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(firebase.updateUser).not.toHaveBeenCalled();
    },
  );
  it.each(['request', 'confirm'])('rejects invalid and unverified tokens on %s', async (step) => {
    const body = {
      currentPassword: OLD,
      ...(step === 'confirm' ? { newPassword: NEW, code: '123456' } : {}),
    };
    firebase.verifyIdToken.mockRejectedValueOnce(new Error('Synthetic invalid token'));
    error((await post(step, body).expect(401)).body, 401, 'Invalid token');
    const accepted = await firebase.verifyIdToken('synthetic');
    firebase.verifyIdToken.mockResolvedValueOnce({ ...accepted, email_verified: false });
    error((await post(step, body).expect(401)).body, 401, 'Email verification required');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });
  it.each([
    ['request', {}],
    ['request', { currentPassword: OLD, uid: 'another' }],
    ['confirm', { currentPassword: OLD, newPassword: NEW }],
    ['confirm', { currentPassword: OLD, newPassword: NEW, code: '12345' }],
    ['confirm', { currentPassword: OLD, newPassword: NEW, code: 'abcdef' }],
    ['confirm', { currentPassword: OLD, newPassword: 'short1', code: '123456' }],
    ['confirm', { currentPassword: OLD, newPassword: '12345678', code: '123456' }],
    ['confirm', { currentPassword: OLD, newPassword: 'abcdefgh', code: '123456' }],
    ['confirm', { currentPassword: OLD, newPassword: NEW, code: '123456', uid: 'another' }],
  ])('validates %s body %# through the application pipe', async (step, body) => {
    const response = await post(step, body).expect(400);
    expect(response.body).toMatchObject({
      success: false,
      statusCode: 400,
      message: 'Validation failed',
      fields: ANY_OBJECT,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });
  it('rejects unchanged passwords before credential verification', async () => {
    const response = await post('confirm', {
      currentPassword: OLD,
      newPassword: OLD,
      code: '123456',
    }).expect(400);
    error(response.body, 400, 'New password must be different from the current password.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['missing', 'purpose', 'consumed', 'account', 'expired', 'attempts', 'wrong'])(
    'rejects %s code state',
    async (state) => {
      await requestCode().expect(200);
      const code = sentCode();
      const record = records.get(UID)!;
      if (state === 'missing') records.delete(UID);
      if (state === 'purpose') record.purpose = 'registration';
      if (state === 'consumed') record.consumedAt = new Date();
      if (state === 'account') {
        records.set('another-uid', record);
        records.delete(UID);
      }
      if (state === 'expired') record.expiresAt = new Date(Date.now() - 1);
      if (state === 'attempts') record.attempts = 5;
      const wrongCode = code === '000000' ? '000001' : '000000';
      const response = await confirm({ code: state === 'wrong' ? wrongCode : code }).expect(
        state === 'attempts' ? 429 : 400,
      );
      error(
        response.body,
        state === 'attempts' ? 429 : 400,
        state === 'expired'
          ? 'Verification code has expired.'
          : state === 'attempts'
            ? 'Too many verification attempts. Request a new code.'
            : 'Invalid verification code.',
      );
      if (state === 'wrong') expect(records.get(UID)?.attempts).toBe(1);
      if (state === 'expired' || state === 'attempts') expect(records.has(UID)).toBe(false);
      expect(firebase.updateUser).not.toHaveBeenCalled();
    },
  );
  it('deletes the code on the last wrong attempt and rejects subsequent use', async () => {
    await requestCode().expect(200);
    records.get(UID)!.attempts = 4;
    await confirm({ code: sentCode() === '000000' ? '000001' : '000000' }).expect(429);
    expect(records.has(UID)).toBe(false);
    await confirm().expect(400);
    expect(firebase.updateUser).not.toHaveBeenCalled();
  });
  it('rejects a consumed code replay even when supplied with the new current password', async () => {
    await requestCode().expect(200);
    await confirm().expect(200);
    await confirm({ currentPassword: NEW, newPassword: 'AnotherPass3' }).expect(400);
    expect(firebase.updateUser).toHaveBeenCalledTimes(1);
  });
  it('leaves password unchanged and skips revocation/cleanup when update rejects', async () => {
    await requestCode().expect(200);
    firebase.updateUser.mockRejectedValueOnce(new Error('Synthetic update failure'));
    await confirm().expect(500);
    expect(password).toBe(OLD);
    expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
    expect(records.get(UID)?.consumedAt).toBeNull();
  });
  it('can return 500 after changing the password if refresh-token revocation fails', async () => {
    await requestCode().expect(200);
    firebase.revokeRefreshTokens.mockRejectedValueOnce(new Error('Synthetic revoke failure'));
    await confirm().expect(500);
    expect(password).toBe(NEW);
    expect(records.get(UID)?.consumedAt).toBeNull();
    expect(events).not.toContain('consume');
    await confirm().expect(401);
    expect(firebase.updateUser).toHaveBeenCalledTimes(1);
  });
  it.each(['consume', 'delete', 'both'])(
    'retains existing best-effort cleanup behavior when %s fails',
    async (failure) => {
      await requestCode().expect(200);
      if (failure !== 'delete')
        codeSet.mockRejectedValueOnce(new Error('Synthetic consume failure'));
      if (failure !== 'consume')
        codeDelete.mockRejectedValueOnce(new Error('Synthetic delete failure'));
      await confirm().expect(200);
      expect(password).toBe(NEW);
      expect(firebase.revokeRefreshTokens).toHaveBeenCalledWith(UID);
      if (failure === 'consume') expect(records.has(UID)).toBe(false);
      if (failure === 'delete') expect(records.get(UID)?.consumedAt).toBeInstanceOf(Date);
      if (failure === 'both') expect(records.get(UID)?.consumedAt).toBeNull();
    },
  );
  it('keeps a stored code without lastSentAt when email dispatch fails', async () => {
    mail.sendVerificationCode.mockRejectedValueOnce(new Error('Synthetic mail failure'));
    await requestCode().expect(500);
    expect(records.get(UID)?.lastSentAt).toBeNull();
    expect(password).toBe(OLD);
  });
  it.each(['request', 'confirm'])(
    'limits %s to five attempts despite a lower global fallback',
    async (step) => {
      const body = {
        currentPassword: 'WrongPass1',
        ...(step === 'confirm' ? { newPassword: NEW, code: '123456' } : {}),
      };
      for (let i = 0; i < 5; i++) await post(step, body).expect(401);
      const response = await post(step, body).expect(429);
      error(response.body, 429, 'Too many requests, please try again later.');
      expect(response.headers['retry-after']).toBeDefined();
      expect(fetchMock).toHaveBeenCalledTimes(5);
    },
  );
  it('mounts only versioned POST request/confirm paths and no obsolete single-step route', async () => {
    for (const step of ['request', 'confirm']) {
      await request(app.getHttpServer()).post(`/auth/change-password/${step}`).expect(404);
      await request(app.getHttpServer()).get(`/v1/auth/change-password/${step}`).expect(404);
    }
    await request(app.getHttpServer()).post('/v1/auth/change-password').expect(404);
  });
});
