CREATE TABLE `pipeline_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`generation_version` integer DEFAULT 1 NOT NULL,
	`stage_attempts` integer DEFAULT 0 NOT NULL,
	`max_stage_attempts` integer DEFAULT 3 NOT NULL,
	`current_stage` text,
	`research_artifact` text,
	`design_artifact` text,
	`website_dir` text,
	`preview_url` text,
	`simulated` integer DEFAULT false NOT NULL,
	`scenario` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `pipeline_runs_business_idx` ON `pipeline_runs` (`business_id`);--> statement-breakpoint
CREATE INDEX `pipeline_runs_status_idx` ON `pipeline_runs` (`status`);--> statement-breakpoint
ALTER TABLE `agent_executions` ADD `timeout_at` integer;--> statement-breakpoint
ALTER TABLE `agent_executions` ADD `simulated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_executions` ADD `scenario` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `simulated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `scenario` text;--> statement-breakpoint
ALTER TABLE `deployments` ADD `simulated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `deployments` ADD `scenario` text;--> statement-breakpoint
ALTER TABLE `message_send_attempts` ADD `simulated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `message_send_attempts` ADD `scenario` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `classification` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `classification_confidence` real;--> statement-breakpoint
ALTER TABLE `messages` ADD `classified_at` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `simulated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `scenario` text;