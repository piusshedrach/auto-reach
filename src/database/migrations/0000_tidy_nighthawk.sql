CREATE TABLE `agent_execution_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`level` text DEFAULT 'info' NOT NULL,
	`message` text NOT NULL,
	`payload` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `agent_executions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agent_execution_logs_execution_idx` ON `agent_execution_logs` (`execution_id`);--> statement-breakpoint
CREATE TABLE `agent_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`business_id` text NOT NULL,
	`agent_type` text NOT NULL,
	`provider` text NOT NULL,
	`provider_config` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`process_id` integer,
	`workspace_path` text NOT NULL,
	`started_at` integer,
	`last_heartbeat_at` integer,
	`completed_at` integer,
	`result` text,
	`error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `agent_executions_task_idx` ON `agent_executions` (`task_id`);--> statement-breakpoint
CREATE INDEX `agent_executions_status_idx` ON `agent_executions` (`status`);--> statement-breakpoint
CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`asset_type` text NOT NULL,
	`original_filename` text,
	`local_path` text NOT NULL,
	`mime_type` text,
	`source_url` text,
	`source_reference` text,
	`verification_status` text DEFAULT 'unverified' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `assets_business_idx` ON `assets` (`business_id`);--> statement-breakpoint
CREATE TABLE `businesses` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`phone` text NOT NULL,
	`email` text,
	`website` text,
	`location` text,
	`category` text,
	`status` text NOT NULL,
	`resume_state` text,
	`import_id` text,
	`workspace_path` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`import_id`) REFERENCES `imports`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `businesses_phone_idx` ON `businesses` (`phone`);--> statement-breakpoint
CREATE INDEX `businesses_status_idx` ON `businesses` (`status`);--> statement-breakpoint
CREATE INDEX `businesses_import_idx` ON `businesses` (`import_id`);--> statement-breakpoint
CREATE INDEX `businesses_category_idx` ON `businesses` (`category`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_chat_id` text NOT NULL,
	`last_message_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_provider_chat_uq` ON `conversations` (`provider`,`provider_chat_id`);--> statement-breakpoint
CREATE INDEX `conversations_business_idx` ON `conversations` (`business_id`);--> statement-breakpoint
CREATE TABLE `deployments` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`task_id` text,
	`provider` text NOT NULL,
	`external_deployment_id` text,
	`url` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`generation_version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `deployments_business_idx` ON `deployments` (`business_id`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text,
	`type` text NOT NULL,
	`payload` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `events_business_idx` ON `events` (`business_id`);--> statement-breakpoint
CREATE INDEX `events_type_idx` ON `events` (`type`);--> statement-breakpoint
CREATE TABLE `imports` (
	`id` text PRIMARY KEY NOT NULL,
	`filename` text NOT NULL,
	`total_rows` integer DEFAULT 0 NOT NULL,
	`successful_rows` integer DEFAULT 0 NOT NULL,
	`failed_rows` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`errors` text DEFAULT '[]' NOT NULL,
	`report` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `message_send_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`business_id` text NOT NULL,
	`provider` text NOT NULL,
	`attempt` integer NOT NULL,
	`status` text NOT NULL,
	`provider_message_id` text,
	`error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `message_send_attempts_business_idx` ON `message_send_attempts` (`business_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_send_attempts_message_attempt_uq` ON `message_send_attempts` (`message_id`,`attempt`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text,
	`conversation_id` text,
	`provider_message_id` text,
	`direction` text NOT NULL,
	`message_type` text NOT NULL,
	`content` text,
	`delivery_status` text DEFAULT 'pending' NOT NULL,
	`received_at` integer,
	`sent_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_provider_message_uq` ON `messages` (`provider_message_id`);--> statement-breakpoint
CREATE INDEX `messages_business_idx` ON `messages` (`business_id`);--> statement-breakpoint
CREATE INDEX `messages_conversation_idx` ON `messages` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `opt_outs` (
	`id` text PRIMARY KEY NOT NULL,
	`phone` text NOT NULL,
	`reason` text,
	`source` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `opt_outs_phone_uq` ON `opt_outs` (`phone`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`topic` text NOT NULL,
	`payload` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`available_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`published_at` integer
);
--> statement-breakpoint
CREATE INDEX `outbox_status_available_idx` ON `outbox` (`status`,`available_at`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`business_id` text NOT NULL,
	`queue` text NOT NULL,
	`type` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`input` text,
	`output` text,
	`idempotency_key` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`available_at` integer NOT NULL,
	`depends_on` text DEFAULT '[]' NOT NULL,
	`lease_owner` text,
	`lease_expires_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`business_id`) REFERENCES `businesses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_idempotency_key_uq` ON `tasks` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `tasks_claim_idx` ON `tasks` (`queue`,`status`,`available_at`);--> statement-breakpoint
CREATE INDEX `tasks_business_idx` ON `tasks` (`business_id`);