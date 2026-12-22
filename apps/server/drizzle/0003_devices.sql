CREATE TABLE `devices` (
  `id` varchar(24) NOT NULL,
  `user_id` int NOT NULL,
  `name` varchar(80) NOT NULL,
  `token_hash` varchar(64) NOT NULL,
  `app_version` varchar(40),
  `last_seen_at` datetime,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `devices_token` (`token_hash`),
  KEY `devices_user` (`user_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `pairings` (
  `id` varchar(64) NOT NULL,
  `code_hash` varchar(64) NOT NULL,
  `device_name` varchar(80) NOT NULL,
  `user_id` int,
  `expires_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `pairings_code` (`code_hash`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `imports` (
  `user_id` int NOT NULL,
  `source_key` varchar(190) NOT NULL,
  `item_id` int,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `source_key`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
