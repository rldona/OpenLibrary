ALTER TABLE `ebooks` ADD `favorite` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `hidden` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ebooks` ADD `notes` text DEFAULT '' NOT NULL;