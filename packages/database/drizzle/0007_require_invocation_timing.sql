ALTER TABLE "model_invocations" DROP CONSTRAINT "model_invocations_timing_check";--> statement-breakpoint
ALTER TABLE "model_invocations" ADD CONSTRAINT "model_invocations_outcome_timing_check" CHECK (("model_invocations"."duration_ms" is null and "model_invocations"."turn_elapsed_ms" is null
          and "model_invocations"."catalog_ms" is null and "model_invocations"."inference_ms" is null)
        or ("model_invocations"."duration_ms" is not null and "model_invocations"."turn_elapsed_ms" is not null
          and "model_invocations"."turn_elapsed_ms" between 0 and 9007199254740991
          and ("model_invocations"."catalog_ms" is null or "model_invocations"."catalog_ms" between 0 and "model_invocations"."turn_elapsed_ms")
          and ("model_invocations"."inference_ms" is null or "model_invocations"."inference_ms" between 0 and "model_invocations"."turn_elapsed_ms")));