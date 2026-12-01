// Owner-approved employment application acknowledgment. The copy is fixed by
// the owner directive; this module only adds a branded HTML rendering and a
// safe plain-text fallback. It never implies hiring, acceptance or an
// interview guarantee.

import { brandWords } from '../config/brand.ts';
import { EMAIL_ROUTING } from '../config/email-routing.ts';

const PALETTE = {
  cream: '#f9f3ed',
  card: '#ffffff',
  ink: '#302429',
  inkSoft: '#4a3b40',
  muted: '#8c7a70',
  rose: '#b15a6f',
  champagneText: '#6d5426',
  border: '#e4d5c7',
} as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface CareerApplicationAcknowledgmentInput {
  firstName?: string;
}

export interface CareerApplicationAcknowledgment {
  subject: string;
  html: string;
  text: string;
}

export const CAREER_APPLICATION_ACKNOWLEDGMENT_SUBJECT =
  'Thank You for Applying to Sparkling Standard!';

export function buildCareerApplicationAcknowledgment(
  input: CareerApplicationAcknowledgmentInput = {},
): CareerApplicationAcknowledgment {
  const firstName = String(input.firstName ?? '').trim().slice(0, 80);
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  const plain = [
    greeting,
    '',
    'Thank you for your interest in joining Sparkling Standard Cleaning Co.!',
    '',
    "We've received your application and appreciate you taking the time to reach out. We're excited to learn more about you and will be reviewing your information shortly.",
    '',
    'Expect to hear back from us very soon regarding the next steps!',
    '',
    'Thank you again for considering Sparkling Standard. We look forward to connecting with you.',
    '',
    'Warm regards,',
    '',
    'The Sparkling Standard Team',
    'Sparkling Standard Cleaning Co.',
    'Standards That Sparkle.',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Thank You for Applying to Sparkling Standard!</title>
</head>
<body style="margin:0;padding:0;background:${PALETTE.cream};">
  <div style="background:${PALETTE.cream};padding:24px 12px;">
    <table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" style="max-width:600px;">
      <tr>
        <td style="background:${PALETTE.card};border:1px solid ${PALETTE.border};border-radius:12px;padding:32px;">
          <p style="margin:0 0 2px;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:700;color:${PALETTE.ink};">Sparkling <span style="letter-spacing:.12em;">STANDARD</span></p>
          <p style="margin:0 0 20px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${PALETTE.champagneText};">${escapeHtml(brandWords.tagline)}</p>
          <h1 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',serif;font-size:23px;color:${PALETTE.ink};">We received your application</h1>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">Thank you for your interest in joining Sparkling Standard Cleaning Co.!</p>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">We've received your application and appreciate you taking the time to reach out. We're excited to learn more about you and will be reviewing your information shortly.</p>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">Expect to hear back from us very soon regarding the next steps!</p>
          <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">Thank you again for considering Sparkling Standard. We look forward to connecting with you.</p>
          <p style="margin:0 0 2px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">Warm regards,</p>
          <p style="margin:0 0 2px;font-size:15px;line-height:1.6;color:${PALETTE.ink};font-weight:700;">The Sparkling Standard Team</p>
          <p style="margin:0 0 2px;font-size:15px;line-height:1.6;color:${PALETTE.inkSoft};">Sparkling Standard Cleaning Co.</p>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:${PALETTE.rose};font-weight:700;">Standards That Sparkle.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${PALETTE.border};">
            <tr>
              <td style="padding:14px 0 0;font-size:12px;line-height:1.6;color:${PALETTE.muted};">
                Questions? Reply to this message or email ${escapeHtml(EMAIL_ROUTING.hiring)}.<br>
                sparkling-standard.com<br>
                This message confirms receipt of your application only. It is not an offer, acceptance or interview guarantee.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </div>
</body>
</html>`;

  return {
    subject: CAREER_APPLICATION_ACKNOWLEDGMENT_SUBJECT,
    html,
    text: plain,
  };
}