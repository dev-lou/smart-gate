-- 022: one log row per sync_id
-- ==============================
-- The kiosk already sends a `sync_id` with every log and treats a repeated one
-- as "already stored". Without a unique index the database cannot enforce that,
-- so a lost response plus a retry could store the same read twice.
--
-- Run this once in the Supabase SQL editor. It is safe to run again.

-- 1. Remove duplicates first, keeping the earliest stored row of each pair.
delete from public.access_logs a
using public.access_logs b
where a.sync_id is not null
  and a.sync_id = b.sync_id
  and a.id > b.id;

-- 2. Enforce the rule for every future insert.
create unique index if not exists access_logs_sync_id_key
  on public.access_logs (sync_id);
