-- Adopt existing installations without replacing their tables or rows.
CREATE TABLE IF NOT EXISTS `feed_validators` (
	`feed_url` text PRIMARY KEY NOT NULL,
	`etag` text,
	`last_modified` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `news_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source` text NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`summary` text,
	`content_hash` text NOT NULL,
	`published_at` text,
	`fetched_at` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `news_items_url_unique` ON `news_items` (`url`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_news_items_status` ON `news_items` (`status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_news_items_hash` ON `news_items` (`content_hash`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `post_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`post_id` integer NOT NULL,
	`type` text NOT NULL,
	`source` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_post_events_post` ON `post_events` (`post_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_post_events_type` ON `post_events` (`type`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `posts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`title` text,
	`slug` text,
	`summary` text,
	`body` text NOT NULL,
	`item_ids` text NOT NULL,
	`sources` text,
	`first_comment` text,
	`hashtags` text,
	`topics` text,
	`model` text NOT NULL,
	`prompt_version` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_posts_kind` ON `posts` (`kind`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_posts_status` ON `posts` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_posts_slug_unique` ON `posts` (`slug`) WHERE slug IS NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`items_fetched` integer DEFAULT 0 NOT NULL,
	`items_new` integer DEFAULT 0 NOT NULL,
	`posts_created` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sources` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`kind` text DEFAULT 'rss' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`last_ok_at` text,
	`last_error_at` text,
	`last_error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `sources_url_unique` ON `sources` (`url`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sources_enabled` ON `sources` (`enabled`);
