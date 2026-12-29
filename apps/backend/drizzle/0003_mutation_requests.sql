-- Client request IDs and compact receipts for idempotent mutation settling.
-- Adds only a new table so `nodes` and its search/identity triggers are untouched.
CREATE TABLE `mutation_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`receipt` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "mutation_requests_id_present" CHECK(length(id) > 0),
	CONSTRAINT "mutation_requests_state_valid" CHECK(state IN ('landed', 'closed')),
	CONSTRAINT "mutation_requests_receipt_matches_state" CHECK((state = 'landed' AND receipt IS NOT NULL AND json_valid(receipt) AND json_type(receipt) = 'object') OR (state = 'closed' AND receipt IS NULL)),
	CONSTRAINT "mutation_requests_created_at_safe" CHECK(typeof(created_at) = 'integer' AND created_at >= 0 AND created_at <= 9007199254740991)
);
