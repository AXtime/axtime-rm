-- SPDX-License-Identifier: AGPL-3.0-only
-- Phase 13 (P13.5): the role of whoever sent an event photo, so "Block this uploader" only ever
-- blocks a visitor (`photo_uploader`), never a volunteer whose PIN sign-in has since ended.
ALTER TABLE photos ADD COLUMN uploaded_by_role TEXT;
