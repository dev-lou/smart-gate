-- ============================================================
-- 021: Guest data-privacy consent (Data Privacy Act of 2012, RA 10173).
-- ============================================================
-- Guest registration (guard station + admin dashboard) now requires a
-- consent checkbox before saving. The tick is recorded here so consent
-- is provable, not just a UI gesture. Pre-021 rows default to FALSE
-- (grandfathered); every new registration writes TRUE + timestamp.
-- Kiosk sync is untouched — it never selects these columns.
-- Run this in the Supabase SQL Editor.
-- ============================================================

ALTER TABLE guests ADD COLUMN IF NOT EXISTS consent_given BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
