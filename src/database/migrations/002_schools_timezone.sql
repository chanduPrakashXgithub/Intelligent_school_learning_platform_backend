-- Add institutional IANA timezone column to schools without breaking existing rows
-- Rollback (manual): ALTER TABLE schools DROP COLUMN timezone

ALTER TABLE schools
    ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata' AFTER address;
