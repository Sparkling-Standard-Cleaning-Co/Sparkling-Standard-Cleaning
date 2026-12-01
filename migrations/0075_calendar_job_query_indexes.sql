-- Administrative calendar/job query indexes.
CREATE INDEX IF NOT EXISTS idx_appointments_booking_request
  ON appointments(booking_request_id);
CREATE INDEX IF NOT EXISTS idx_appointment_resources_appointment
  ON appointment_resources(appointment_id, team_member_id);
CREATE INDEX IF NOT EXISTS idx_calendar_links_appointment
  ON calendar_links(appointment_id, last_synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_recurring_occurrences_appointment
  ON recurring_occurrences(appointment_id, status, occurrence_date);
CREATE INDEX IF NOT EXISTS idx_requests_start_status
  ON booking_requests(start_at, status, archived_at, closed_at);
CREATE INDEX IF NOT EXISTS idx_requests_customer_start
  ON booking_requests(customer_id, start_at);
