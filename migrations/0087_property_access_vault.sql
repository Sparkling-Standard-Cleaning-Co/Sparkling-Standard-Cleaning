-- Encrypted property-access vault, time-limited reveal tokens and audit trail.
-- Additive only: no existing property, customer, signing or financial row is
-- changed. Secrets are stored only as AES-GCM ciphertext encrypted by the
-- application with PROPERTY_ACCESS_VAULT_KEY (fail closed when unavailable).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS property_access_vault (
  id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  access_method TEXT NOT NULL CHECK (access_method IN ('lockbox','key','call_owner','front_desk','other')),
  label TEXT NOT NULL DEFAULT '',
  secret_ciphertext TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  expires_at TEXT,
  purge_after TEXT,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  revoked_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  revoked_at TEXT,
  last_revealed_at TEXT,
  reveal_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_property_access_vault_property
  ON property_access_vault(property_id, status);

CREATE INDEX IF NOT EXISTS idx_property_access_vault_customer
  ON property_access_vault(customer_id, status);

CREATE INDEX IF NOT EXISTS idx_property_access_vault_expiry
  ON property_access_vault(status, expires_at);

CREATE TABLE IF NOT EXISTS property_access_reveals (
  id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL REFERENCES property_access_vault(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  actor_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  actor_team_member_id TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_property_access_reveals_vault
  ON property_access_reveals(vault_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_property_access_reveals_expiry
  ON property_access_reveals(expires_at);

CREATE TABLE IF NOT EXISTS property_access_audit (
  id TEXT PRIMARY KEY,
  vault_id TEXT REFERENCES property_access_vault(id) ON DELETE SET NULL,
  property_id TEXT NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  actor_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  actor_team_member_id TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('created','updated','revoked','reveal_granted','revealed','expired','denied')),
  detail TEXT NOT NULL DEFAULT '',
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_property_access_audit_property
  ON property_access_audit(property_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_property_access_audit_customer
  ON property_access_audit(customer_id, created_at DESC);
