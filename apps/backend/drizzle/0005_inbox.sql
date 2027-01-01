-- Built-in system-owned `/inbox` root area.
-- Added via ALTER TABLE so `nodes` is not rebuilt and `nodes_identity_immutable` and the three
-- `nodes_fts_*` triggers remain intact.
ALTER TABLE `nodes` ADD COLUMN `system_role` text CONSTRAINT `nodes_system_role_valid` CHECK(system_role IS NULL OR (system_role = 'inbox' AND type = 'area' AND parent_id IS NULL));
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_system_role` ON `nodes` (`system_role`) WHERE system_role IS NOT NULL;
--> statement-breakpoint
-- If a root `/inbox` area already exists, move its slug aside so its children, authored content,
-- archive state, and favorite remain intact, then always seed a clean built-in `/inbox`.
UPDATE `nodes`
SET
  `slug` = 'inbox-' || `id`,
  `revision` = `revision` + 1,
  `updated_at` = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE `parent_id` IS NULL AND `slug` = 'inbox';
--> statement-breakpoint
INSERT INTO `nodes` (`type`, `parent_id`, `parent_type`, `slug`, `title`, `body`, `body_text`, `system_role`, `created_at`, `updated_at`)
SELECT
  'area',
  NULL,
  NULL,
  'inbox',
  'Inbox',
  '{"type":"doc","content":[{"type":"paragraph"}]}',
  '',
  'inbox',
  sampled.now,
  sampled.now
FROM (SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS now) AS sampled;
--> statement-breakpoint
CREATE TRIGGER nodes_system_role_immutable
BEFORE UPDATE OF system_role ON nodes
FOR EACH ROW
WHEN NEW.system_role IS NOT OLD.system_role
BEGIN
  SELECT RAISE(ABORT, 'nodes system_role is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER nodes_system_node_protected
BEFORE DELETE ON nodes
FOR EACH ROW
WHEN OLD.system_role IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'system nodes cannot be deleted');
END;
