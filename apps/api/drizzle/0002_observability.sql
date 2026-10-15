-- C: trace storage, shaped for the LangGraph nodes that will fill it later.
CREATE TABLE IF NOT EXISTS "answer_feedback" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner" text DEFAULT '' NOT NULL,
	"session_id" uuid,
	"workspace_id" uuid,
	"message_id" uuid,
	"question" text DEFAULT '' NOT NULL,
	"rating" text NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "trace_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trace_id" text NOT NULL,
	"kind" text NOT NULL,
	"owner" text DEFAULT '' NOT NULL,
	"session_id" uuid,
	"workspace_id" uuid,
	"question" text DEFAULT '' NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"error" text,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "trace_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"parent_id" uuid,
	"node" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"input_preview" text,
	"output_preview" text,
	"latency_ms" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "trace_steps" ADD CONSTRAINT "trace_steps_run_id_trace_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."trace_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "answer_feedback_owner_created_idx" ON "answer_feedback" USING btree ("owner","created_at" desc);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "answer_feedback_rating_idx" ON "answer_feedback" USING btree ("rating","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_runs_owner_created_idx" ON "trace_runs" USING btree ("owner","created_at" desc);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_runs_session_idx" ON "trace_runs" USING btree ("session_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_steps_run_idx" ON "trace_steps" USING btree ("run_id","started_at");
