-- Ebooks join the change log, so devices get the ones already listed on their next pull.
INSERT INTO `change_log` (`entity`, `entity_id`, `op`, `version`, `fields`, `session_id`, `at`)
SELECT 'ebook', `id`, 'create', `version`, '{}', NULL, `updated_at`
FROM `ebooks` WHERE `deleted_at` IS NULL AND `missing_since` IS NULL;
