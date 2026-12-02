import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Transporter } from 'nodemailer';
import type { MpinEmailSender } from './mpin.service';
import { MPIN_NODEMAILER_TRANSPORTER } from './mpin-nodemailer.provider';
import {
  buildMpinLinkEmailHtml,
  buildVerificationCodeEmailHtml,
  getRideGuardLogoAttachments,
} from '@/infra/mail/email-templates';

@Injectable()
export class NodemailerMpinEmailSender implements MpinEmailSender {
  constructor(
    @Inject(MPIN_NODEMAILER_TRANSPORTER) private readonly transporter: Transporter,
    private readonly config: ConfigService,
  ) {}

  private get from(): string {
    return this.config.get<string>('SMTP_FROM') ?? '"RideGuard" <noreply@rideguard.ph>';
  }

  async sendCode(to: string, code: string, purpose: 'change' | 'recovery'): Promise<void> {
    const label = purpose === 'change' ? 'Change' : 'Recovery';
    await this.transporter.sendMail({
      from: this.from,
      to,
      subject: `Your RideGuard MPIN ${label} Code`,
      text: `Your RideGuard MPIN verification code is ${code}. This code will expire in 10 minutes and can only be used once. Never share this code with anyone.`,
      html: buildVerificationCodeEmailHtml(code, `MPIN ${label} Verification Code`),
      attachments: getRideGuardLogoAttachments(),
    });
  }

  async sendEmailLink(to: string, link: string, purpose: 'change' | 'recovery'): Promise<void> {
    const label = purpose === 'change' ? 'Change' : 'Recovery';
    await this.transporter.sendMail({
      from: this.from,
      to,
      subject: `RideGuard MPIN ${label} Link`,
      text: `Click the link below to verify and update your RideGuard MPIN:\n\n${link}\n\nThis link expires in 15 minutes.`,
      html: buildMpinLinkEmailHtml(link, purpose),
      attachments: getRideGuardLogoAttachments(),
    });
  }
}