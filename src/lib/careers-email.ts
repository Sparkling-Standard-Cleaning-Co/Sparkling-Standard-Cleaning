// Shared applicant acknowledgment delivery. Both the public application
// endpoint and the owner retry action use this path so delivery records,
// idempotency and branded copy cannot diverge.

import type { CommunicationEnv } from './admin/communications.ts';
import {
  DEPARTMENT_ADDRESSES,
  readCommunicationSettings,
  recordNotificationDelivery,
  type DepartmentKey,
} from './admin/communications.ts';
import { sendAdminEmailDetailed } from './admin/email.ts';
import type { D1Database } from './admin/d1.ts';
import { EMAIL_ROUTING } from '../config/email-routing.ts';
import { buildCareerApplicationAcknowledgment } from './careers-acknowledgment.ts';

export interface CareerAcknowledgmentInput {
  id: string;
  email: string;
  firstName?: string;
}

export async function sendCareerApplicationAcknowledgment(
  db: D1Database,
  env: CommunicationEnv,
  input: CareerAcknowledgmentInput,
): Promise<{ sent: boolean; recipient: string; error?: string }> {
  const email = input.email.trim().toLowerCase();
  const recipient = email;
  if (!email) return { sent: false, recipient, error: 'applicant_email_missing' };
  let department: DepartmentKey = 'hiring';
  let replyTo: string = EMAIL_ROUTING.hiring;
  try {
    const communications = await readCommunicationSettings(db);
    department = communications.settings.replyTo.careers;
    replyTo = DEPARTMENT_ADDRESSES[department] ?? EMAIL_ROUTING.hiring;
  } catch {
    // A communications-settings read failure must not turn a saved application
    // into a failed submission. Use the approved hiring fallback.
  }
  const acknowledgement = buildCareerApplicationAcknowledgment(
    input.firstName ? { firstName: input.firstName } : {},
  );
  const delivery = await sendAdminEmailDetailed(
    env,
    email,
    acknowledgement,
    `career-ack-${input.id}`,
    {
      replyTo,
      from: env.RESEND_FROM_EMAIL?.trim() || EMAIL_ROUTING.notificationsSender,
    },
  );
  const status = delivery.ok
    ? 'sent'
    : env.RESEND_API_KEY?.trim()
      ? 'failed'
      : 'suppressed';
  await recordNotificationDelivery(db, {
    eventKey: 'careers_application',
    department,
    recipient,
    status,
    ...(delivery.providerId ? { providerId: delivery.providerId } : {}),
    ...(delivery.error ? { errorCode: delivery.error.slice(0, 200) } : {}),
    relatedType: 'career_application',
    relatedId: input.id,
  }).catch(() => undefined);
  return {
    sent: delivery.ok,
    recipient,
    ...(delivery.ok ? {} : { error: delivery.error || 'provider_rejected' }),
  };
}