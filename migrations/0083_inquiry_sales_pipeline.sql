-- Inquiry-centered sales pipeline stored on the authoritative leads records.
-- No duplicate opportunity entity is created: each inquiry carries its stage,
-- ownership, next action, follow-up date and estimated value directly.
PRAGMA foreign_keys = ON;

ALTER TABLE leads ADD COLUMN pipeline_stage TEXT NOT NULL DEFAULT 'new'
  CHECK (pipeline_stage IN (
    'new','contacted','estimate_preparing','estimate_sent',
    'follow_up','won','lost','nurture'
  ));
ALTER TABLE leads ADD COLUMN opportunity_owner_admin_user_id TEXT
  REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN next_action TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN follow_up_at TEXT;
ALTER TABLE leads ADD COLUMN estimated_value_cents INTEGER;
ALTER TABLE leads ADD COLUMN lost_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE leads ADD COLUMN last_contact_at TEXT;
ALTER TABLE leads ADD COLUMN pipeline_stage_changed_at TEXT;

UPDATE leads SET pipeline_stage = CASE
  WHEN status = 'contacted' THEN 'contacted'
  WHEN status = 'quoted' THEN 'estimate_sent'
  WHEN status = 'converted' THEN 'won'
  WHEN status = 'lost' THEN 'lost'
  WHEN status = 'archived' THEN 'nurture'
  ELSE 'new'
END;

CREATE TABLE IF NOT EXISTS lead_stage_history (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  from_stage TEXT NOT NULL DEFAULT '',
  to_stage TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  lost_reason TEXT NOT NULL DEFAULT '',
  changed_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_lead_stage_history_lead
  ON lead_stage_history(lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_pipeline
  ON leads(branch_id, pipeline_stage, follow_up_at);
CREATE INDEX IF NOT EXISTS idx_leads_owner
  ON leads(opportunity_owner_admin_user_id, pipeline_stage);
