-- The host creates databases as latin1: use full Unicode (emoji, all scripts) from the start.
ALTER DATABASE CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `users` (
  `id` int AUTO_INCREMENT NOT NULL,
  `account_id` int NOT NULL,
  `email` varchar(190) NOT NULL,
  `nickname` varchar(30) NOT NULL,
  `locale` varchar(10) NOT NULL DEFAULT 'en',
  `blocked` boolean NOT NULL DEFAULT false,
  `expanded_categories` text,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `users_id` PRIMARY KEY(`id`),
  CONSTRAINT `users_account` UNIQUE(`account_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `categories` (
  `id` int AUTO_INCREMENT NOT NULL,
  `user_id` int NOT NULL,
  `parent_id` int,
  `name` varchar(200) NOT NULL,
  `icon` varchar(32),
  `color` varchar(16),
  `position` int NOT NULL DEFAULT 0,
  `todoist_id` varchar(40),
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `categories_id` PRIMARY KEY(`id`),
  INDEX `categories_user` (`user_id`, `parent_id`, `position`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `category_fields` (
  `id` int AUTO_INCREMENT NOT NULL,
  `category_id` int NOT NULL,
  `name` varchar(100) NOT NULL,
  `type` enum('text','number','date','url','checkbox','select') NOT NULL DEFAULT 'text',
  `options` text,
  `position` int NOT NULL DEFAULT 0,
  CONSTRAINT `category_fields_id` PRIMARY KEY(`id`),
  INDEX `fields_category` (`category_id`, `position`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `items` (
  `id` int AUTO_INCREMENT NOT NULL,
  `user_id` int NOT NULL,
  `category_id` int,
  `parent_id` int,
  `title` varchar(500) NOT NULL,
  `description` mediumtext,
  `position` int NOT NULL DEFAULT 0,
  `due_date` date,
  `done_at` datetime,
  `todoist_id` varchar(40),
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `items_id` PRIMARY KEY(`id`),
  INDEX `items_list` (`user_id`, `category_id`, `parent_id`, `position`),
  INDEX `items_parent` (`parent_id`, `position`),
  INDEX `items_due` (`user_id`, `due_date`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `item_values` (
  `item_id` int NOT NULL,
  `field_id` int NOT NULL,
  `value` text NOT NULL,
  CONSTRAINT `item_values_pk` PRIMARY KEY(`item_id`, `field_id`),
  INDEX `values_field` (`field_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `comments` (
  `id` int AUTO_INCREMENT NOT NULL,
  `item_id` int NOT NULL,
  `user_id` int NOT NULL,
  `body` mediumtext NOT NULL,
  `todoist_id` varchar(40),
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `comments_id` PRIMARY KEY(`id`),
  INDEX `comments_item` (`item_id`, `created_at`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
--> statement-breakpoint
CREATE TABLE `files` (
  `id` int AUTO_INCREMENT NOT NULL,
  `user_id` int NOT NULL,
  `item_id` int,
  `comment_id` int,
  `name` varchar(255) NOT NULL,
  `mime` varchar(120) NOT NULL,
  `size` int NOT NULL,
  `width` int,
  `height` int,
  `has_thumb` boolean NOT NULL DEFAULT false,
  `storage_key` varchar(64) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `files_id` PRIMARY KEY(`id`),
  INDEX `files_item` (`item_id`),
  INDEX `files_comment` (`comment_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
