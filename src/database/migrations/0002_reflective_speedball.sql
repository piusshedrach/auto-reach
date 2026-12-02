ALTER TABLE `businesses` ADD `follow_up_due_at` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `task_id` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `outbound_kind` text;