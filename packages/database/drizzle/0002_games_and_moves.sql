CREATE TYPE "public"."ai_provider" AS ENUM('openai', 'anthropic', 'google', 'openrouter');--> statement-breakpoint
CREATE TYPE "public"."chess_color" AS ENUM('white', 'black');--> statement-breakpoint
CREATE TYPE "public"."game_command_kind" AS ENUM('move', 'pause', 'resume', 'abort', 'resign', 'technical_loss', 'room_join', 'invitation_replace', 'invitation_revoke');--> statement-breakpoint
CREATE TYPE "public"."ai_game_mode" AS ENUM('ai_vs_ai', 'ai_vs_human', 'human_vs_human');--> statement-breakpoint
CREATE TYPE "public"."game_result" AS ENUM('*', '1-0', '0-1', '1/2-1/2');--> statement-breakpoint
CREATE TYPE "public"."game_state" AS ENUM('configuring', 'active', 'paused', 'completed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."seat_type" AS ENUM('human', 'ai');--> statement-breakpoint
CREATE TYPE "public"."termination_reason" AS ENUM('checkmate', 'human_resignation', 'model_technical_loss', 'stalemate', 'insufficient_material', 'threefold_repetition', 'fifty_move_rule', 'aborted');--> statement-breakpoint
CREATE TABLE "game_commands" (
	"game_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"kind" "game_command_kind" NOT NULL,
	"pause_reason" text,
	"version" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_commands_game_id_command_id_pk" PRIMARY KEY("game_id","command_id"),
	CONSTRAINT "game_commands_version_check" CHECK ("game_commands"."version" between 1 and 9007199254740991),
	CONSTRAINT "game_commands_pause_reason_required" CHECK ("game_commands"."kind" <> 'pause' or "game_commands"."pause_reason" is not null),
	CONSTRAINT "game_commands_pause_reason_kind_check" CHECK ("game_commands"."pause_reason" is null
      or ("game_commands"."kind" = 'move' and "game_commands"."pause_reason" = 'step')
      or ("game_commands"."kind" = 'pause' and "game_commands"."pause_reason" in
        ('manual', 'provider_error', 'controller_expired', 'recovery', 'invalid_parameters', 'execution_interrupted', 'step')))
);
--> statement-breakpoint
CREATE TABLE "game_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"color" "chess_color" NOT NULL,
	"seat_type" "seat_type" NOT NULL,
	"guest_session_id" uuid,
	"user_id" uuid,
	"provider" "ai_provider",
	"model_id" text,
	"parameters" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_participants_identity_check" CHECK (num_nonnulls("game_participants"."guest_session_id", "game_participants"."user_id") <= 1
        and ("game_participants"."seat_type" = 'human' or ("game_participants"."guest_session_id" is null and "game_participants"."user_id" is null))),
	CONSTRAINT "game_participants_configuration_check" CHECK (("game_participants"."seat_type" = 'human' and "game_participants"."provider" is null
        and "game_participants"."model_id" is null and "game_participants"."parameters" is null)
      or ("game_participants"."seat_type" = 'ai' and "game_participants"."provider" is not null
        and "game_participants"."model_id" is not null and "game_participants"."parameters" is not null)),
	CONSTRAINT "game_participants_model_id_check" CHECK ("game_participants"."model_id" is null or (length("game_participants"."model_id") between 1 and 256
        and "game_participants"."model_id" ~ '^~?[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*$')),
	CONSTRAINT "game_participants_parameters_check" CHECK ("game_participants"."parameters" is null or (jsonb_typeof("game_participants"."parameters") = 'object'
      and octet_length("game_participants"."parameters"::text) <= 512
      and "game_participants"."parameters" - array['temperature', 'reasoningEffort', 'maxOutputTokens'] = '{}'::jsonb
      and (not ("game_participants"."parameters" ? 'temperature') or case
        when jsonb_typeof("game_participants"."parameters"->'temperature') = 'number'
        then ("game_participants"."parameters"->>'temperature')::numeric between 0 and 9007199254740991
        else false end)
      and (not ("game_participants"."parameters" ? 'reasoningEffort') or (
        jsonb_typeof("game_participants"."parameters"->'reasoningEffort') = 'string'
        and length("game_participants"."parameters"->>'reasoningEffort') between 1 and 64
        and "game_participants"."parameters"->>'reasoningEffort' ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]*$'))
      and (not ("game_participants"."parameters" ? 'maxOutputTokens') or case
        when jsonb_typeof("game_participants"."parameters"->'maxOutputTokens') = 'number'
        then ("game_participants"."parameters"->>'maxOutputTokens')::numeric between 1 and 9007199254740991
          and mod(("game_participants"."parameters"->>'maxOutputTokens')::numeric, 1) = 0
        else false end)))
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_guest_session_id" uuid,
	"owner_user_id" uuid,
	"is_sandbox" boolean DEFAULT false NOT NULL,
	"mode" "ai_game_mode",
	"state" "game_state" NOT NULL,
	"result" "game_result" NOT NULL,
	"termination_reason" "termination_reason",
	"fen" text NOT NULL,
	"pgn" text NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "games_owner_check" CHECK (case when "games"."mode"::text = 'human_vs_human'
        then "games"."owner_guest_session_id" is null
          and ("games"."owner_user_id" is not null or "games"."state" in ('completed', 'aborted'))
        else num_nonnulls("games"."owner_guest_session_id", "games"."owner_user_id") = 1 end),
	CONSTRAINT "games_sandbox_owner_check" CHECK (not "games"."is_sandbox" or "games"."owner_guest_session_id" is not null),
	CONSTRAINT "games_version_check" CHECK ("games"."version" between 0 and 9007199254740991),
	CONSTRAINT "games_mode_scope_check" CHECK ("games"."is_sandbox" = ("games"."mode" is null)),
	CONSTRAINT "games_position_check" CHECK (length("games"."fen") > 0 and length("games"."pgn") > 0),
	CONSTRAINT "games_lifecycle_check" CHECK (
    ("games"."state" in ('configuring', 'active', 'paused') and "games"."result" = '*' and "games"."termination_reason" is null)
    or ("games"."state" = 'completed' and "games"."result" in ('1-0', '0-1') and "games"."termination_reason" is not null
      and "games"."termination_reason" in ('checkmate', 'human_resignation', 'model_technical_loss'))
    or ("games"."state" = 'completed' and "games"."result" = '1/2-1/2' and "games"."termination_reason" is not null
      and "games"."termination_reason" in ('stalemate', 'insufficient_material', 'threefold_repetition', 'fifty_move_rule'))
    or ("games"."state" = 'aborted' and "games"."result" = '*' and "games"."termination_reason" is not null
      and "games"."termination_reason" = 'aborted')
  )
);
--> statement-breakpoint
CREATE TABLE "moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"ply" integer NOT NULL,
	"uci" text NOT NULL,
	"san" text NOT NULL,
	"fen" text NOT NULL,
	"command_id" uuid NOT NULL,
	"version" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moves_ply_check" CHECK ("moves"."ply" > 0),
	CONSTRAINT "moves_version_check" CHECK ("moves"."version" between 1 and 9007199254740991),
	CONSTRAINT "moves_uci_check" CHECK ("moves"."uci" ~ '^[a-h][1-8][a-h][1-8][qrbn]?$'
    and length("moves"."uci") in (4, 5) and left("moves"."uci", 2) <> substring("moves"."uci" from 3 for 2)),
	CONSTRAINT "moves_position_check" CHECK (length("moves"."san") > 0 and length("moves"."fen") > 0)
);
--> statement-breakpoint
CREATE TABLE "game_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"user_id" uuid,
	"guest_session_id" uuid,
	CONSTRAINT "game_slots_identity_check" CHECK (num_nonnulls("game_slots"."user_id", "game_slots"."guest_session_id") = 1),
	CONSTRAINT "game_slots_scope_check" CHECK ("game_slots"."scope" in ('ordinary', 'sandbox') and ("game_slots"."scope" = 'ordinary' or "game_slots"."guest_session_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "game_commands" ADD CONSTRAINT "game_commands_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_owner_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("owner_guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moves" ADD CONSTRAINT "moves_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_slots" ADD CONSTRAINT "game_slots_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_slots" ADD CONSTRAINT "game_slots_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_slots" ADD CONSTRAINT "game_slots_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_commands_version_unique" ON "game_commands" USING btree ("game_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "game_participants_color_unique" ON "game_participants" USING btree ("game_id","color");--> statement-breakpoint
CREATE UNIQUE INDEX "game_participants_guest_unique" ON "game_participants" USING btree ("game_id","guest_session_id");--> statement-breakpoint
CREATE INDEX "game_participants_guest_idx" ON "game_participants" USING btree ("guest_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "game_participants_account_unique" ON "game_participants" USING btree ("game_id","user_id");--> statement-breakpoint
CREATE INDEX "game_participants_account_idx" ON "game_participants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "games_owner_idx" ON "games" USING btree ("owner_guest_session_id");--> statement-breakpoint
CREATE INDEX "games_account_owner_idx" ON "games" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "games_account_history_idx" ON "games" USING btree ("owner_user_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "games"."state" in ('completed', 'aborted') and not "games"."is_sandbox" and "games"."mode" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "games_one_unfinished_per_account" ON "games" USING btree ("owner_user_id") WHERE "games"."state" in ('active', 'paused');--> statement-breakpoint
CREATE UNIQUE INDEX "games_one_unfinished_per_guest_scope" ON "games" USING btree ("owner_guest_session_id","is_sandbox") WHERE "games"."state" in ('active', 'paused');--> statement-breakpoint
CREATE UNIQUE INDEX "moves_ply_unique" ON "moves" USING btree ("game_id","ply");--> statement-breakpoint
CREATE UNIQUE INDEX "moves_command_unique" ON "moves" USING btree ("game_id","command_id");--> statement-breakpoint
CREATE UNIQUE INDEX "moves_version_unique" ON "moves" USING btree ("game_id","version");--> statement-breakpoint
CREATE INDEX "game_slots_game_idx" ON "game_slots" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "game_slots_account_scope_unique" ON "game_slots" USING btree ("user_id","scope");--> statement-breakpoint
CREATE UNIQUE INDEX "game_slots_guest_scope_unique" ON "game_slots" USING btree ("guest_session_id","scope");