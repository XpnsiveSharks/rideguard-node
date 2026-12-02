import fs from 'node:fs';
import path from 'node:path';
import type { Attachment } from 'nodemailer/lib/mailer';
import type { SosLocation } from '@/modules/sos/sos.types';

export const RIDEGUARD_LOGO_CID = 'rideguard-logo';

const FONT_FAMILY = "'Roboto', 'Segoe UI', Arial, sans-serif";

/**
 * Resolves the RideGuard logo path in both compiled (`dist/`) and source (`src/`) runs.
 */
export function resolveRideGuardLogoPath(): string | null {
  const candidates = [
    path.join(__dirname, '..', '..', 'assets', 'logo.png'),
    path.join(process.cwd(), 'src', 'assets', 'logo.png'),
    path.join(process.cwd(), 'dist', 'assets', 'logo.png'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/**
 * Returns the inline CID attachment for the RideGuard logo when available on disk.
 */
export function getRideGuardLogoAttachments(): Attachment[] {
  const logoPath = resolveRideGuardLogoPath();
  if (!logoPath) return [];
  return [
    {
      filename: 'logo.png',
      path: logoPath,
      cid: RIDEGUARD_LOGO_CID,
    },
  ];
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Formats a 6-digit verification code with a middle space (e.g. `355137` -> `355 137`).
 */
export function formatVerificationCode(code: string): string {
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed)) {
    return `${trimmed.slice(0, 3)} ${trimmed.slice(3)}`;
  }
  return trimmed;
}

interface EmailShellOptions {
  title: string;
  subtitleHtml: string;
  bodyHtml: string;
}

/**
 * Wraps email content in the centered RideGuard card layout with the inline logo header.
 */
export function buildRideGuardEmailHtml({
  title,
  subtitleHtml,
  bodyHtml,
}: EmailShellOptions): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link
      href="https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;600&display=swap"
      rel="stylesheet"
    />
  </head>
  <body style="margin: 0; padding: 0; background-color: #F4F7FC; font-family: ${FONT_FAMILY};">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #F4F7FC;">
      <tr>
        <td align="center" style="padding: 36px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 480px; margin: 0 auto;">
            <tr>
              <td align="center" style="padding-bottom: 24px;">
                <img
                  src="cid:${RIDEGUARD_LOGO_CID}"
                  alt="RideGuard"
                  width="140"
                  style="display: block; margin: 0 auto; width: 140px; max-width: 100%; height: auto; border: 0;"
                />
              </td>
            </tr>
            <tr>
              <td
                align="center"
                style="background-color: #FFFFFF; border-radius: 16px; padding: 36px 28px; text-align: center;"
              >
                <h1
                  style="margin: 0 0 12px 0; font-family: ${FONT_FAMILY}; font-weight: 500; font-size: 16pt; line-height: 1.3; color: #000000; text-align: center;"
                >
                  ${escapeHtml(title)}
                </h1>
                <p
                  style="margin: 0 0 24px 0; font-family: ${FONT_FAMILY}; font-weight: 300; font-size: 8pt; line-height: 1.5; color: #4A5568; text-align: center;"
                >
                  ${subtitleHtml}
                </p>
                ${bodyHtml}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function buildVerificationCodeEmailHtml(
  code: string,
  title = 'Verification Code',
): string {
  const formattedCode = escapeHtml(formatVerificationCode(code));
  return buildRideGuardEmailHtml({
    title,
    subtitleHtml:
      'This code will expire in 10 minutes and can only be used once.<br />Never share this code with anyone.',
    bodyHtml: `<p style="margin: 0; font-family: ${FONT_FAMILY}; font-weight: 600; font-size: 24pt; line-height: 1.2; letter-spacing: 1px; color: #000000; text-align: center;">${formattedCode}</p>`,
  });
}

export function buildMpinLinkEmailHtml(
  link: string,
  purpose: 'change' | 'recovery',
): string {
  const label = purpose === 'change' ? 'Change' : 'Recovery';
  const safeLink = escapeHtml(link);
  return buildRideGuardEmailHtml({
    title: `MPIN ${label} Link`,
    subtitleHtml:
      'Click the button below to verify and update your RideGuard MPIN.<br />This link will expire in 15 minutes and can only be used once.',
    bodyHtml: `
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 0 auto 20px auto;">
        <tr>
          <td align="center" style="border-radius: 8px; background-color: #1B2A4A;">
            <a
              href="${safeLink}"
              target="_blank"
              rel="noopener noreferrer"
              style="display: inline-block; padding: 12px 28px; font-family: ${FONT_FAMILY}; font-weight: 500; font-size: 11pt; color: #FFFFFF; text-decoration: none;"
            >
              Verify MPIN
            </a>
          </td>
        </tr>
      </table>
      <p style="margin: 0; font-family: ${FONT_FAMILY}; font-weight: 300; font-size: 8pt; line-height: 1.5; color: #718096; text-align: center; word-break: break-all;">
        If the button does not work, copy and paste this link:<br />
        <a href="${safeLink}" style="color: #1B2A4A; text-decoration: underline;">${safeLink}</a>
      </p>
    `,
  });
}

export function buildSosEmailHtml(input: {
  requesterName: string;
  location: SosLocation | null;
  event: string;
  isEnded?: boolean;
}): string {
  const safeName = escapeHtml(input.requesterName);
  const safeEvent = escapeHtml(input.event);
  const title = input.isEnded ? 'RideGuard SOS Ended' : 'RideGuard SOS Alert';
  const mapUrl = input.location
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${input.location.latitude},${input.location.longitude}`)}`
    : null;

  const locationHtml = mapUrl
    ? `
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 0 auto 20px auto;">
        <tr>
          <td align="center" style="border-radius: 8px; background-color: #1B2A4A;">
            <a
              href="${escapeHtml(mapUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              style="display: inline-block; padding: 12px 24px; font-family: ${FONT_FAMILY}; font-weight: 500; font-size: 11pt; color: #FFFFFF; text-decoration: none;"
            >
              View Location on Map
            </a>
          </td>
        </tr>
      </table>
    `
    : `<p style="margin: 0 0 20px 0; font-family: ${FONT_FAMILY}; font-weight: 400; font-size: 10pt; color: #4A5568; text-align: center;">Location was unavailable.</p>`;

  return buildRideGuardEmailHtml({
    title,
    subtitleHtml: `RideGuard SOS for <strong>${safeName}</strong>.<br />${safeEvent}`,
    bodyHtml: `
      ${locationHtml}
      <p style="margin: 0; font-family: ${FONT_FAMILY}; font-weight: 300; font-size: 8pt; line-height: 1.5; color: #718096; text-align: center;">
        Do not assume the rider is safe solely because the SOS ended.
      </p>
    `,
  });
}
