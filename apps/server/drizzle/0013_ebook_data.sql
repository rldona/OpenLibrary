ALTER TABLE `ebook_files` ADD `read_state` text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE `ebook_files` ADD `data` text;--> statement-breakpoint
ALTER TABLE `ebook_files` ADD `cover_asset_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `ebooks` ADD `subtitle` text;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `series` text;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `series_index` real;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `language` text;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `publisher` text;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `published_year` integer;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `isbn13` text;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `cover_asset_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `ebooks` ADD `owner_fields` text DEFAULT '[]' NOT NULL;