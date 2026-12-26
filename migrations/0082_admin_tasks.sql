-- Human tasks and follow-ups for the administrative workspace.
-- Tasks are internal operational records, optionally linked to existing
-- customers, leads, appointments or invoices. They never replace the
-- underlying business records and never trigger customer communication.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS admin_tasks (
  id TEXT PRIMARY KEY,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'follow_up'
    CHECK (category IN ('follow_up','customer','sales','scheduling','billing','documents','operations','other')),
  priority TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','completed','cancelled')),
  due_date TEXT,
  assigned_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  completed_at TEXT,
  completed_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_tasks_status_due
  ON admin_tasks(status, due_date, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_tasks_customer
  ON admin_tasks(customer_id, status, due_date);
CREATE INDEX IF NOT EXISTS idx_admin_tasks_lead
  ON admin_tasks(lead_id, status);
CREATE INDEX IF NOT EXISTS idx_admin_tasks_branch
  ON admin_tasks(branch_id, status, due_date);
