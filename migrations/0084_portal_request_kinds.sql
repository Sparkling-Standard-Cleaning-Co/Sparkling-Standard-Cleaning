-- Expand customer portal request kinds for cancellation and profile/correction
-- requests while preserving every existing request row.
PRAGMA foreign_keys = ON;

CREATE TABLE customer_portal_requests_new (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'question','reschedule','cancellation','billing','service','documents','profile'
  )),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','reviewing','resolved','closed')),
  department TEXT NOT NULL DEFAULT 'customerService',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO customer_portal_requests_new
  (id, customer_id, appointment_id, kind, message, status, department, created_at, updated_at)
SELECT id, customer_id, appointment_id, kind, message, status, department, created_at, updated_at
FROM customer_portal_requests;

DROP TABLE customer_portal_requests;
ALTER TABLE customer_portal_requests_new RENAME TO customer_portal_requests;

CREATE INDEX IF NOT EXISTS idx_portal_requests_customer
  ON customer_portal_requests(customer_id, created_at DESC);
