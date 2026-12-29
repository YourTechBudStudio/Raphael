-- Photo preview cache state and byte size on `files`.
-- Both columns start NULL for existing rows. CHECK constraints are written so they never evaluate
-- to NULL in SQLite.
ALTER TABLE `files` ADD COLUMN `preview_state` text CONSTRAINT `files_preview_state_valid` CHECK(preview_state IS NULL OR preview_state IN ('ready', 'unavailable'));
--> statement-breakpoint
ALTER TABLE `files` ADD COLUMN `preview_size_bytes` integer CONSTRAINT `files_preview_size_matches_state` CHECK((preview_state IS 'ready') = (preview_size_bytes IS NOT NULL) AND (preview_size_bytes IS NULL OR (typeof(preview_size_bytes) = 'integer' AND preview_size_bytes > 0 AND preview_size_bytes <= 9007199254740991)));
