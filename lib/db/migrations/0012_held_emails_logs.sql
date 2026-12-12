CREATE TABLE "bk_download_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"user_label" text NOT NULL,
	"kind" text NOT NULL,
	"item_id" text NOT NULL,
	"order_id" uuid,
	"filename" text NOT NULL,
	"mode" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bk_intake_held" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" serial NOT NULL,
	"message_id" text NOT NULL,
	"mailbox" text NOT NULL,
	"imap_folder" text NOT NULL,
	"imap_uid" bigint,
	"subject" text DEFAULT '' NOT NULL,
	"from_address" text NOT NULL,
	"sent_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"raw_object_path" text NOT NULL,
	"reason" text NOT NULL,
	"po_numbers" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'held' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"release_result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bk_intake_held_seq_unique" UNIQUE("seq"),
	CONSTRAINT "bk_intake_held_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "bk_intake_held_raw_object_path_unique" UNIQUE("raw_object_path")
);
--> statement-breakpoint
CREATE INDEX "bk_download_log_order_idx" ON "bk_download_log" USING btree ("order_id","at");--> statement-breakpoint
CREATE INDEX "bk_download_log_user_idx" ON "bk_download_log" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "bk_intake_held_status_idx" ON "bk_intake_held" USING btree ("status","created_at");--> statement-breakpoint
-- The activity log is append-only: entries can be added, never edited or
-- deleted, even by the app's own database account. The one change allowed is
-- the database itself blanking order_id / source_email_id when that order or
-- email is permanently deleted (purged from the Bin); everything else stays.
CREATE OR REPLACE FUNCTION bk_activity_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'The activity log is append-only: entries cannot be deleted';
  END IF;
  IF (to_jsonb(NEW) - 'order_id' - 'source_email_id') = (to_jsonb(OLD) - 'order_id' - 'source_email_id')
     AND (NEW.order_id IS NOT DISTINCT FROM OLD.order_id OR NEW.order_id IS NULL)
     AND (NEW.source_email_id IS NOT DISTINCT FROM OLD.source_email_id OR NEW.source_email_id IS NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The activity log is append-only: entries cannot be changed';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS bk_activity_append_only ON "bk_activity";--> statement-breakpoint
CREATE TRIGGER bk_activity_append_only BEFORE UPDATE OR DELETE ON "bk_activity"
  FOR EACH ROW EXECUTE FUNCTION bk_activity_append_only();--> statement-breakpoint
CREATE OR REPLACE FUNCTION bk_download_log_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The download log is append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS bk_download_log_append_only ON "bk_download_log";--> statement-breakpoint
CREATE TRIGGER bk_download_log_append_only BEFORE UPDATE OR DELETE ON "bk_download_log"
  FOR EACH ROW EXECUTE FUNCTION bk_download_log_append_only();
