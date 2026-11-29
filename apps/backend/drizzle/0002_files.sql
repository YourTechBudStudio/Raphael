-- Files (ADR 0008), and the `nodes` checks that place them: a resource kind `file`, and a resource
-- parent that holds only files. Hand-authored, because a CHECK change needs a table rebuild and a
-- generated rebuild drops the triggers below (see `0001_triggers_and_seed.sql`).
--
-- ** Foreign-key enforcement is suspended for the whole migration call ** (`migrate.ts`), because
-- dropping `nodes`, the parent of three foreign keys, cannot commit with it on. So a migration that can
-- disturb references must check them itself, as the guards at the end of this one do. The guards fail a
-- statement, which rolls back the whole migration.
--
-- The rebuild keeps every id, so `nodes_fts`, keyed by rowid, stays valid, and carries the
-- `sqlite_sequence` value so `AUTOINCREMENT` still never reuses an id.
CREATE TABLE `__new_nodes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`kind` text,
	`parent_id` integer,
	`parent_type` text,
	`slug` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`active` integer DEFAULT 0 NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`body_text` text NOT NULL,
	FOREIGN KEY (`parent_id`,`parent_type`) REFERENCES `nodes`(`id`,`type`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "nodes_type_supported" CHECK(type IN ('area', 'project', 'resource')),
	CONSTRAINT "nodes_kind_valid" CHECK((type = 'resource') = (kind IS NOT NULL) AND (kind IS NULL OR kind IN ('note', 'file'))),
	CONSTRAINT "nodes_active_valid" CHECK(active IN (0, 1) AND (active = 0 OR type = 'project')),
	CONSTRAINT "nodes_title_present" CHECK(length(title) > 0),
	CONSTRAINT "nodes_slug_present" CHECK(length(slug) > 0),
	CONSTRAINT "nodes_id_safe" CHECK(typeof(id) = 'integer' AND id > 0 AND id <= 9007199254740991),
	CONSTRAINT "nodes_revision_safe" CHECK(typeof(revision) = 'integer' AND revision > 0 AND revision <= 9007199254740991),
	CONSTRAINT "nodes_created_at_safe" CHECK(typeof(created_at) = 'integer' AND created_at >= 0 AND created_at <= 9007199254740991),
	CONSTRAINT "nodes_updated_at_safe" CHECK(typeof(updated_at) = 'integer' AND updated_at >= 0 AND updated_at <= 9007199254740991),
	CONSTRAINT "nodes_parent_pair" CHECK((parent_id IS NULL) = (parent_type IS NULL)),
	CONSTRAINT "nodes_root_is_area" CHECK(parent_type IS NOT NULL OR type = 'area'),
	CONSTRAINT "nodes_allowed_parentage" CHECK(parent_type IS NULL
        OR (parent_type = 'area' AND type IN ('area', 'project', 'resource'))
        OR (parent_type = 'project' AND type = 'resource')
        OR (parent_type = 'resource' AND type = 'resource' AND kind = 'file')),
	CONSTRAINT "nodes_not_self_parent" CHECK(parent_id IS NULL OR parent_id <> id),
	CONSTRAINT "nodes_body_json" CHECK(json_valid(body) AND json_type(body) = 'object'),
	CONSTRAINT "nodes_tags_json" CHECK(json_valid(tags) AND json_type(tags) = 'array'),
	CONSTRAINT "nodes_metadata_json" CHECK(json_valid(metadata) AND json_type(metadata) = 'object')
);
--> statement-breakpoint
INSERT INTO `__new_nodes`("id", "type", "kind", "parent_id", "parent_type", "slug", "revision", "title", "description", "body", "tags", "active", "metadata", "created_at", "updated_at", "body_text") SELECT "id", "type", "kind", "parent_id", "parent_type", "slug", "revision", "title", "description", "body", "tags", "active", "metadata", "created_at", "updated_at", "body_text" FROM `nodes`;
--> statement-breakpoint
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'nodes') WHERE name = '__new_nodes';
--> statement-breakpoint
DROP TABLE `nodes`;
--> statement-breakpoint
ALTER TABLE `__new_nodes` RENAME TO `nodes`;
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_sibling_slug` ON `nodes` (`parent_id`,`slug`) WHERE parent_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_root_slug` ON `nodes` (`slug`) WHERE parent_id IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `nodes_id_type` ON `nodes` (`id`,`type`);
--> statement-breakpoint
CREATE TRIGGER nodes_identity_immutable
BEFORE UPDATE OF id, type, created_at ON nodes
FOR EACH ROW
WHEN NEW.id IS NOT OLD.id
  OR NEW.type IS NOT OLD.type
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'nodes identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER nodes_fts_after_insert AFTER INSERT ON nodes BEGIN
  INSERT INTO nodes_fts(rowid, title, description, body_text) VALUES (new.id, new.title, new.description, new.body_text);
END;
--> statement-breakpoint
CREATE TRIGGER nodes_fts_after_delete AFTER DELETE ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, title, description, body_text) VALUES ('delete', old.id, old.title, old.description, old.body_text);
END;
--> statement-breakpoint
CREATE TRIGGER nodes_fts_after_update AFTER UPDATE OF title, description, body_text ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, title, description, body_text) VALUES ('delete', old.id, old.title, old.description, old.body_text);
  INSERT INTO nodes_fts(rowid, title, description, body_text) VALUES (new.id, new.title, new.description, new.body_text);
END;
--> statement-breakpoint
CREATE TABLE `files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`node_id` integer,
	`storage_key` text NOT NULL,
	`file_name` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	`marked_at` integer,
	FOREIGN KEY (`node_id`) REFERENCES `nodes`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "files_id_safe" CHECK(typeof(id) = 'integer' AND id > 0 AND id <= 9007199254740991),
	CONSTRAINT "files_storage_key_shape" CHECK(length(storage_key) = 32 AND storage_key NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "files_file_name_present" CHECK(length(file_name) > 0),
	CONSTRAINT "files_media_type_present" CHECK(length(media_type) > 0),
	CONSTRAINT "files_size_safe" CHECK(typeof(size_bytes) = 'integer' AND size_bytes >= 0 AND size_bytes <= 9007199254740991),
	CONSTRAINT "files_created_at_safe" CHECK(typeof(created_at) = 'integer' AND created_at >= 0 AND created_at <= 9007199254740991),
	CONSTRAINT "files_marked_at_safe" CHECK(marked_at IS NULL OR (typeof(marked_at) = 'integer' AND marked_at >= 0 AND marked_at <= 9007199254740991)),
	CONSTRAINT "files_link_or_mark" CHECK(node_id IS NULL OR marked_at IS NULL)
);
--> statement-breakpoint
CREATE INDEX `files_unlinked_age` ON `files` (`created_at`) WHERE node_id IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `files_node_unique` ON `files` (`node_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `files_storage_key_unique` ON `files` (`storage_key`);
--> statement-breakpoint
-- The reference guard: the temporary table refuses any count but zero.
CREATE TEMP TABLE _migration_guard (violations INTEGER NOT NULL CHECK (violations = 0));
--> statement-breakpoint
INSERT INTO _migration_guard SELECT count(*) FROM pragma_foreign_key_check;
--> statement-breakpoint
DROP TABLE _migration_guard;
--> statement-breakpoint
-- The search-index guard. `rank = 1` is the external-content form, which compares the index with
-- `nodes`; the bare form does not catch a stale index.
INSERT INTO nodes_fts(nodes_fts, rank) VALUES ('integrity-check', 1);