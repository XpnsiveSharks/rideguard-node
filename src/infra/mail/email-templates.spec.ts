import type { ConfigService } from '@nestjs/config';
import type { Transporter } from 'nodemailer';
import type { EnvironmentVariables } from '@/config/env.validation';
import { NodemailerSosEmailSender } from '@/infra/email/sos-email.sender';
import { NodemailerMpinEmailSender } from '@/modules/mpin/mpin-nodemailer.sender';
import {
  buildMpinLinkEmailHtml,
  buildSosEmailHtml,
  buildVerificationCodeEmailHtml,
  formatVerificationCode,
  getRideGuardLogoAttachments,
  resolveRideGuardLogoPath,
  RIDEGUARD_LOGO_CID,
} from './email-templates';
import type { MailTransporterFactory } from './mail.provider';
import { MailService } from './mail.service';

describe('email-templates', () => {
  it('resolves logo.png from src/assets and builds a CID attachment', () => {
    const logoPath = resolveRideGuardLogoPath();
    expect(logoPath).not.toBeNull();
    expect(logoPath).toMatch(/assets[\\/]logo\.png$/);

    const attachments = getRideGuardLogoAttachments();
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      filename: 'logo.png',
      cid: RIDEGUARD_LOGO_CID,
    });
  });

  it('formats 6-digit verification codes with a middle space', () => {
    expect(formatVerificationCode('355137')).toBe('355 137');
    expect(formatVerificationCode(' 123456 ')).toBe('123 456');
    expect(formatVerificationCode('ABC')).toBe('ABC');
  });

  it('renders verification code email with centered logo, Roboto styles, and formatted code', () => {
    const html = buildVerificationCodeEmailHtml('355137');
    expect(html).toContain(`src="cid:${RIDEGUARD_LOGO_CID}"`);
    expect(html).toContain('Verification Code');
    expect(html).toContain('This code will expire in 10 minutes and can only be used once.');
    expect(html).toContain('Never share this code with anyone.');
    expect(html).toContain('355 137');
    expect(html).toContain('font-weight: 500; font-size: 16pt');
    expect(html).toContain('font-weight: 300; font-size: 8pt');
    expect(html).toContain('font-weight: 600; font-size: 24pt');
    expect(html).toContain('text-align: center');
  });

  it('renders MPIN link and SOS emails with the RideGuard card layout and escaped inputs', () => {
    const linkHtml = buildMpinLinkEmailHtml('https://rideguard.ph/verify?t=1&a=2', 'recovery');
    expect(linkHtml).toContain(`src="cid:${RIDEGUARD_LOGO_CID}"`);
    expect(linkHtml).toContain('MPIN Recovery Link');
    expect(linkHtml).toContain('https://rideguard.ph/verify?t=1&amp;a=2');

    const sosHtml = buildSosEmailHtml({
      requesterName: 'Rider <Test>',
      location: { latitude: 14.5995, longitude: 120.9842 },
      event: 'SOS raised at 2026-12-02T10:00:00Z.',
      isEnded: false,
    });
    expect(sosHtml).toContain(`src="cid:${RIDEGUARD_LOGO_CID}"`);
    expect(sosHtml).toContain('RideGuard SOS Alert');
    expect(sosHtml).toContain('Rider &lt;Test&gt;');
    expect(sosHtml).toContain('View Location on Map');
  });
});

describe('Email senders', () => {
  it('MailService sends formatted HTML and CID logo attachment', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const factory: MailTransporterFactory = {
      getTransporter: () => ({ sendMail }) as unknown as Transporter,
    };
    const config = {
      get: jest.fn().mockReturnValue('"RideGuard" <noreply@rideguard.ph>'),
    } as unknown as ConfigService<EnvironmentVariables, true>;

    const service = new MailService(factory, config);
    await service.sendVerificationCode('rider@example.com', '355137');

    expect(sendMail).toHaveBeenCalledTimes(1);
    const payload = sendMail.mock.calls[0][0];
    expect(payload.to).toBe('rider@example.com');
    expect(payload.html).toContain('355 137');
    expect(payload.html).toContain(`cid:${RIDEGUARD_LOGO_CID}`);
    expect(payload.attachments).toHaveLength(1);
  });

  it('NodemailerMpinEmailSender sends branded HTML and CID logo attachment for code and link', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const transporter = { sendMail } as unknown as Transporter;
    const config = {
      get: jest.fn().mockReturnValue('"RideGuard" <noreply@rideguard.ph>'),
    } as unknown as ConfigService;

    const sender = new NodemailerMpinEmailSender(transporter, config);
    await sender.sendCode('rider@example.com', '123456', 'change');
    await sender.sendEmailLink('rider@example.com', 'https://rideguard.ph/mpin', 'recovery');

    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[0][0].html).toContain('123 456');
    expect(sendMail.mock.calls[0][0].html).toContain('MPIN Change Verification Code');
    expect(sendMail.mock.calls[0][0].attachments).toHaveLength(1);
    expect(sendMail.mock.calls[1][0].html).toContain('MPIN Recovery Link');
    expect(sendMail.mock.calls[1][0].attachments).toHaveLength(1);
  });

  it('NodemailerSosEmailSender sends branded HTML and CID logo attachment for SOS start and end', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'SMTP_HOST') return 'smtp.example.com';
        if (key === 'SMTP_USER') return 'user';
        if (key === 'SMTP_PASS') return 'pass';
        return undefined;
      }),
    } as unknown as ConfigService;

    const sender = new NodemailerSosEmailSender(config);
    // Replace internal transporter with mock for unit verification
    (sender as unknown as { transporter: { sendMail: jest.Mock } }).transporter = { sendMail };

    await sender.sendStart({
      to: 'contact@example.com',
      requesterName: 'Juan',
      location: { latitude: 14.6, longitude: 121.0 },
      createdAt: '2026-12-02T10:00:00Z',
    });
    await sender.sendEnd({
      to: 'contact@example.com',
      requesterName: 'Juan',
      location: null,
      endedAt: '2026-12-02T10:15:00Z',
    });

    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[0][0].html).toContain('RideGuard SOS Alert');
    expect(sendMail.mock.calls[0][0].attachments).toHaveLength(1);
    expect(sendMail.mock.calls[1][0].html).toContain('RideGuard SOS Ended');
    expect(sendMail.mock.calls[1][0].html).toContain('Location was unavailable.');
    expect(sendMail.mock.calls[1][0].attachments).toHaveLength(1);
  });
});
