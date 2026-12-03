CREATE TABLE `audit_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	`changes` text NOT NULL,
	`actor` text NOT NULL,
	`occurred_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_audit_entries_entity` ON `audit_entries` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `ix_audit_entries_occurred_at` ON `audit_entries` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `certificate_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`disposal_id` integer NOT NULL,
	`number` text NOT NULL,
	`record_id` integer NOT NULL,
	`record_number` text NOT NULL,
	`title` text NOT NULL,
	`record_type` text NOT NULL,
	`department` text NOT NULL,
	`created_on` text NOT NULL,
	`disposal_date` text,
	FOREIGN KEY (`disposal_id`) REFERENCES `disposals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_id`) REFERENCES `records`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_certificate_entries_record` ON `certificate_entries` (`record_id`);--> statement-breakpoint
CREATE INDEX `ix_certificate_entries_disposal` ON `certificate_entries` (`disposal_id`);--> statement-breakpoint
CREATE TABLE `departments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`is_active` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_departments_code` ON `departments` (`code`);--> statement-breakpoint
CREATE TABLE `disposal_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`disposal_id` integer NOT NULL,
	`record_id` integer NOT NULL,
	FOREIGN KEY (`disposal_id`) REFERENCES `disposals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_id`) REFERENCES `records`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_disposal_items` ON `disposal_items` (`disposal_id`,`record_id`);--> statement-breakpoint
CREATE INDEX `ix_disposal_items_record` ON `disposal_items` (`record_id`);--> statement-breakpoint
CREATE TABLE `disposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`number` text NOT NULL,
	`status` text NOT NULL,
	`comment` text,
	`requested_on` text NOT NULL,
	`requested_by` text NOT NULL,
	`decided_on` text,
	`decided_by` text,
	`rejection_reason` text,
	`completed_on` text,
	`completed_by` text,
	`method` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_disposals_number` ON `disposals` (`number`);--> statement-breakpoint
CREATE TABLE `legal_holds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`number` text NOT NULL,
	`record_id` integer,
	`record_type_id` integer,
	`reason` text NOT NULL,
	`status` text NOT NULL,
	`applied_on` text NOT NULL,
	`applied_by` text NOT NULL,
	`released_on` text,
	`released_by` text,
	`release_reason` text,
	FOREIGN KEY (`record_id`) REFERENCES `records`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_type_id`) REFERENCES `record_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_legal_holds_number` ON `legal_holds` (`number`);--> statement-breakpoint
CREATE INDEX `ix_legal_holds_record` ON `legal_holds` (`record_id`);--> statement-breakpoint
CREATE INDEX `ix_legal_holds_type` ON `legal_holds` (`record_type_id`);--> statement-breakpoint
CREATE TABLE `record_types` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`is_active` integer NOT NULL,
	`retention_months` integer NOT NULL,
	`trigger` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_record_types_code` ON `record_types` (`code`);--> statement-breakpoint
CREATE TABLE `records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`number` text NOT NULL,
	`title` text NOT NULL,
	`location` text,
	`created_on` text NOT NULL,
	`department_id` integer NOT NULL,
	`record_type_id` integer NOT NULL,
	`closed_on` text,
	`closing_event` text,
	`disposal_date` text,
	`status` text NOT NULL,
	`eligible_on` text,
	`disposed_on` text,
	`certificate_number` text,
	`registered_on` text NOT NULL,
	`registered_by` text NOT NULL,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_type_id`) REFERENCES `record_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_records_number` ON `records` (`number`);--> statement-breakpoint
CREATE INDEX `ix_records_disposal` ON `records` (`status`,`disposal_date`);--> statement-breakpoint
CREATE INDEX `ix_records_type` ON `records` (`record_type_id`);