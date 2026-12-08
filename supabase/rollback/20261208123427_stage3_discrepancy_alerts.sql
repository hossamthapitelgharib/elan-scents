-- Rollback of 20261208123427_stage3_discrepancy_alerts: back to «an open discrepancy is alerted once, when it opens».
-- WARNING: dropping discrepancy_alert_state erases the count and times of the alerts already sent (it cannot be rebuilt).
-- The reminder messages already written to public.notifications are NOT deleted (notifications are the admin's history); they stay as they are.
drop trigger if exists discrepancy_closed_quiets_alerts on public.order_discrepancies;
drop function if exists private.discrepancy_closed_quiets_alerts();
drop function if exists public.note_discrepancy_alert_email(uuid[]);
drop function if exists public.claim_discrepancy_alerts(integer);
drop table if exists public.discrepancy_alert_state;
drop function if exists private.discrepancy_alert_interval();
