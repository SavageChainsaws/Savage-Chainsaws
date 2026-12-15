-- Supabase's security advisor flagged bot_requests_set_updated_at() and
-- bot_requests_enforce_status_integrity() (20261215173147_bot_request_inbox.sql)
-- as mutable-search-path - the same WARN-level category this project's
-- own is_admin()/record_invoice_payment() already have, caught immediately
-- after applying that migration rather than left to accumulate. Fixed by
-- pinning search_path the same way every SECURITY DEFINER function in
-- this app already does - these two aren't SECURITY DEFINER, but a
-- mutable search_path is the same class of risk either way (a session
-- that could set search_path before calling a trigger function could, in
-- principle, shadow `public` with another schema's own object of the same
-- name) and pinning it costs nothing.
alter function public.bot_requests_set_updated_at() set search_path = 'public';
alter function public.bot_requests_enforce_status_integrity() set search_path = 'public';
