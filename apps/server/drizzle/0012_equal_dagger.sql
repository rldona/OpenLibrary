CREATE TABLE `ebook_files` (
	`id` text PRIMARY KEY NOT NULL,
	`ebook_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`folder_path` text NOT NULL,
	`name` text NOT NULL,
	`format` text NOT NULL,
	`kind` text NOT NULL,
	`size` integer NOT NULL,
	`md5` text,
	`link` text,
	`created_time` text NOT NULL,
	`modified_time` text NOT NULL,
	`absent_since` text,
	`gone_at` text,
	FOREIGN KEY (`ebook_id`) REFERENCES `ebooks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ebook_files_ebook_idx` ON `ebook_files` (`ebook_id`);--> statement-breakpoint
CREATE TABLE `ebooks` (
	`id` text PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`title` text NOT NULL,
	`sort_title` text NOT NULL,
	`authors` text NOT NULL,
	`sort_author` text NOT NULL,
	`formats` text NOT NULL,
	`folder_path` text NOT NULL,
	`added_at` text NOT NULL,
	`missing_since` text
);
--> statement-breakpoint
CREATE INDEX `ebooks_title_idx` ON `ebooks` (`sort_title`);