// Public lead/estimate intake must never collect property access credentials.
// These keys are stripped server-side even if an older cached client submits them.

export const SENSITIVE_PUBLIC_ACCESS_KEYS = new Set([
  'access_notes',
  'access_instructions',
  'access_code',
  'gate_code',
  'alarm_code',
  'door_code',
  'lockbox_code',
  'lockbox_combination',
]);

export function isSensitivePublicAccessKey(key: string): boolean {
  return SENSITIVE_PUBLIC_ACCESS_KEYS.has(key.trim().toLowerCase());
}
