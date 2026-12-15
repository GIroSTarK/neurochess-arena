ALTER TABLE "game_commands" DROP CONSTRAINT "game_commands_pause_reason_check";--> statement-breakpoint
ALTER TABLE "game_commands" ADD CONSTRAINT "game_commands_pause_reason_kind_check" CHECK ("game_commands"."pause_reason" is null
      or ("game_commands"."kind" = 'move' and "game_commands"."pause_reason" = 'step')
      or ("game_commands"."kind" = 'pause' and "game_commands"."pause_reason" in
        ('manual', 'provider_error', 'controller_expired', 'recovery', 'invalid_parameters', 'execution_interrupted', 'step')));