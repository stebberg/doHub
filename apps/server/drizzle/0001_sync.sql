ALTER TABLE `users`
  ADD `timezone` varchar(64),
  ADD `td_token` text,
  ADD `td_sync_token` text,
  ADD `td_inbox_id` varchar(40),
  ADD `td_status` varchar(20) NOT NULL DEFAULT 'off',
  ADD `td_last_sync_at` datetime,
  ADD `td_last_error` varchar(500),
  ADD `td_lock_until` datetime,
  ADD `po_user` text,
  ADD `po_token` text,
  ADD `notify_morning` varchar(5),
  ADD `notify_due` boolean NOT NULL DEFAULT true,
  ADD `notify_before` int NOT NULL DEFAULT 0,
  ADD `last_summary_on` date;
--> statement-breakpoint
ALTER TABLE `items`
  ADD `due_time` varchar(5),
  ADD `recurrence` varchar(200),
  ADD `reminded_for` varchar(20),
  ADD `td_dirty` int NOT NULL DEFAULT 0,
  ADD `td_state` text;
--> statement-breakpoint
CREATE INDEX `items_dirty` ON `items` (`user_id`, `td_dirty`);
--> statement-breakpoint
CREATE INDEX `items_todoist` ON `items` (`user_id`, `todoist_id`);
--> statement-breakpoint
ALTER TABLE `categories`
  ADD `td_dirty` int NOT NULL DEFAULT 0,
  ADD `td_state` text;
--> statement-breakpoint
ALTER TABLE `comments`
  ADD `td_dirty` int NOT NULL DEFAULT 0,
  ADD `td_state` text;
--> statement-breakpoint
CREATE TABLE `td_deletes` (
  `id` int AUTO_INCREMENT PRIMARY KEY,
  `user_id` int NOT NULL,
  `kind` varchar(10) NOT NULL,
  `todoist_id` varchar(48) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `td_deletes_user` (`user_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
