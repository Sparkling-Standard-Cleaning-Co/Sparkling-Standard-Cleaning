-- Optional owner-selected crew for recurring plans. Empty preserves the
-- existing automatic crew selection from the bookable roster.
ALTER TABLE recurring_plans ADD COLUMN assigned_team_member_ids TEXT NOT NULL DEFAULT '';
