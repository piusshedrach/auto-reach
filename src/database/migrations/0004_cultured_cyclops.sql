CREATE TABLE `research_packages` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`pipeline_run_id` text NOT NULL,
	`execution_id` text,
	`status` text NOT NULL,
	`provider` text NOT NULL,
	`artifact_path` text NOT NULL,
	`notes_path` text NOT NULL,
	`package` text NOT NULL,
	`missing_information` text DEFAULT '[]' NOT NULL,
	`simulated` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pipeline_run_id`) REFERENCES `pipeline_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`) REFERENCES `agent_executions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `research_packages_run_uq` ON `research_packages` (`pipeline_run_id`);--> statement-breakpoint
CREATE INDEX `research_packages_business_idx` ON `research_packages` (`business_id`);