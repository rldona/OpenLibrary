ALTER TABLE `ebook_files` ADD `sha256` text;--> statement-breakpoint
ALTER TABLE `ebook_files` ADD `reader_cover_id` text REFERENCES assets(id);--> statement-breakpoint
ALTER TABLE `ebook_files` ADD `reader_cover_mark` text;