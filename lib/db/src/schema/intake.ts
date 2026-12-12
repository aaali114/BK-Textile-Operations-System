import { bigint, index, jsonb, pgTable, primaryKey, serial, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Where the mailbox reader stopped, per mailbox folder. If the server's
// UIDVALIDITY changes, UIDs restart and the reader rescans that folder
// (duplicates are caught by Message-ID).
export const intakeCursorTable = pgTable(
  "bk_intake_cursor",
  {
    mailbox: text("mailbox").notNull(),
    imapFolder: text("imap_folder").notNull(),
    imapUidvalidity: bigint("imap_uidvalidity", { mode: "number" }).notNull(),
    lastUid: bigint("last_uid", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.mailbox, t.imapFolder] })],
);

// Emails from senders that are not trusted (see artifacts/api-server/src/intake/sender.ts)
// that would have created a new order. They wait here: nothing is created and
// no invoice number is used until a person releases (processes) or rejects them.
export const intakeHeldTable = pgTable(
  "bk_intake_held",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // a small running number, used as the message position when a held email is released
    seq: serial("seq").notNull().unique(),
    messageId: text("message_id").notNull().unique(),
    mailbox: text("mailbox").notNull(),
    imapFolder: text("imap_folder").notNull(),
    imapUid: bigint("imap_uid", { mode: "number" }),
    subject: text("subject").notNull().default(""),
    fromAddress: text("from_address").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    // the whole .eml in private storage
    rawObjectPath: text("raw_object_path").notNull().unique(),
    // why it was held, in plain words
    reason: text("reason").notNull(),
    // PO numbers it would have created orders for
    poNumbers: text("po_numbers").array().notNull().default([]),
    // held | released | rejected
    status: text("status").notNull().default("held"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    // what releasing it did (orders created / linked)
    releaseResult: jsonb("release_result"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bk_intake_held_status_idx").on(t.status, t.createdAt)],
);

// Who downloaded or opened which file. Append-only (database rule, migration 0012).
export const downloadLogTable = pgTable(
  "bk_download_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    userLabel: text("user_label").notNull(),
    // email_attachment | order_file | document
    kind: text("kind").notNull(),
    itemId: text("item_id").notNull(),
    orderId: uuid("order_id"),
    filename: text("filename").notNull(),
    // download | preview | xlsx | pdf
    mode: text("mode").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bk_download_log_order_idx").on(t.orderId, t.at), index("bk_download_log_user_idx").on(t.userId, t.at)],
);
