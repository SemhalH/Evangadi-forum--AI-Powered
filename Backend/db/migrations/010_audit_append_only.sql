-- ================================================================
-- Make moderation audit history append-only through database triggers:
-- any UPDATE or DELETE of a moderation_audit_logs row is rejected.
--
-- Previously numbered 009_audit_append_only.sql (see 009). Safe to run more
-- than once: each trigger is dropped and created again. No rows change.
--
-- Note: MySQL does not run triggers for rows changed by a foreign-key
-- cascade, so these triggers alone do not stop a user deletion from
-- removing that user's audit entries. Migration 011 closes that gap.
--
-- Privileges: the TRIGGER privilege on the forum database. When binary
-- logging is enabled (log_bin = ON) MySQL 5.7 also requires SUPER, or the
-- server setting log_bin_trust_function_creators = 1. Each trigger body is a
-- single statement, so no DELIMITER change is needed in the mysql client.
-- ================================================================

DROP TRIGGER IF EXISTS trg_moderation_audit_no_update;
CREATE TRIGGER trg_moderation_audit_no_update
BEFORE UPDATE ON moderation_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Moderation audit records are append-only';

DROP TRIGGER IF EXISTS trg_moderation_audit_no_delete;
CREATE TRIGGER trg_moderation_audit_no_delete
BEFORE DELETE ON moderation_audit_logs
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Moderation audit records are append-only';
