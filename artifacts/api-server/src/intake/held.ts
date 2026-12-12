import { and, desc, eq } from "drizzle-orm";
import { activityTable, db, intakeHeldTable } from "@workspace/db";
import type { Access } from "../lib/access";
import { parseEml } from "./mime";
import { runIntake, type BlobReader, type BlobStore, type IntakeRunSummary, type MailSource } from "./run";
import { TRUST_ALL } from "./sender";

/**
 * The review queue for emails from untrusted senders that would have created
 * new orders. Releasing one processes it exactly as the mailbox reader would
 * for a trusted sender (creating the order and its BK invoice number);
 * rejecting it keeps it on record and changes nothing.
 */
export class HeldError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export type IntakeScope = { poAllowlist: Set<string>; allPos: boolean };
const who = (a: Access) => a.name || a.email || a.userId;

async function load(id: string) {
  const [h] = await db.select().from(intakeHeldTable).where(eq(intakeHeldTable.id, id));
  if (!h) throw new HeldError(404, "Held email not found");
  return h;
}

const view = (h: typeof intakeHeldTable.$inferSelect) => ({
  id: h.id,
  subject: h.subject,
  fromAddress: h.fromAddress,
  sentAt: h.sentAt,
  receivedAt: h.receivedAt,
  reason: h.reason,
  poNumbers: h.poNumbers,
  status: h.status,
  reviewedBy: h.reviewedBy,
  reviewedAt: h.reviewedAt,
  reviewNote: h.reviewNote,
  createdAt: h.createdAt,
});

export async function listHeld(status: string | undefined) {
  const rows = await db
    .select()
    .from(intakeHeldTable)
    .where(status ? eq(intakeHeldTable.status, status) : undefined)
    .orderBy(desc(intakeHeldTable.createdAt))
    .limit(200);
  return rows.map(view);
}

/** One held email with what a person needs to judge it: the text, the attachments' names, the authenticity results. */
export async function getHeld(id: string, blobs: BlobReader) {
  const h = await load(id);
  const email = await parseEml(await blobs.get(h.rawObjectPath));
  return {
    ...view(h),
    toAddresses: email.to,
    ccAddresses: email.cc,
    bodyText: email.bodyText.slice(0, 20_000),
    attachments: email.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, sizeBytes: a.content.length })),
    authResults: email.authResults.slice(0, 5),
  };
}

/** A mailbox of one message: the held email, at its own position so it is stored once. */
async function singleMessage(h: typeof intakeHeldTable.$inferSelect, raw: Buffer): Promise<MailSource> {
  const e = await parseEml(raw);
  const envelope = { uid: h.seq, subject: e.subject, messageId: e.messageId, inReplyTo: e.inReplyTo, references: e.references, fromAddress: e.fromAddress, internalDate: h.receivedAt };
  return {
    mailbox: "held-review",
    folder: "released",
    open: async () => ({ uidValidity: 1 }),
    listAfter: async (after) => (h.seq > after ? [envelope] : []),
    fetchRaw: async () => raw,
    close: async () => {},
  };
}

export async function releaseHeld(a: Access, id: string, dryRun: boolean, blobs: BlobStore & BlobReader, scope: IntakeScope): Promise<IntakeRunSummary> {
  const h = await load(id);
  if (h.status !== "held") throw new HeldError(409, `This email was already ${h.status}.`);
  const raw = await blobs.get(h.rawObjectPath);
  const summary = await runIntake({
    source: await singleMessage(h, raw),
    blobs,
    dryRun,
    poAllowlist: scope.poAllowlist,
    allPos: scope.allPos,
    startDate: null,
    rescanFromUid: h.seq,
    senderPolicy: TRUST_ALL, // a person has checked it
  });
  if (dryRun) return summary;
  const result = summary.emails[0] ?? null;
  const ok = !!result && (result.outcome === "stored" || result.outcome === "duplicate");
  if (!ok) throw new HeldError(409, `Releasing did not store the email: ${result?.error ?? summary.errors.join("; ") ?? "unknown reason"}. It stays held.`);
  await db
    .update(intakeHeldTable)
    .set({ status: "released", reviewedBy: who(a), reviewedAt: new Date(), releaseResult: { orders: result.orders, ordersCreated: summary.ordersCreated } })
    .where(and(eq(intakeHeldTable.id, id), eq(intakeHeldTable.status, "held")));
  await db.insert(activityTable).values({
    actor: who(a),
    actorId: a.userId,
    description: `Released held email "${h.subject}" from ${h.fromAddress}${summary.ordersCreated.length ? `: created ${summary.ordersCreated.join(", ")}` : ""}`,
    entityType: "intake",
    entityId: id,
    source: "staff",
    action: "intake.released",
    details: { from: h.fromAddress, poNumbers: h.poNumbers, ordersCreated: summary.ordersCreated },
  });
  return summary;
}

export async function rejectHeld(a: Access, id: string, note: string | null) {
  const h = await load(id);
  if (h.status !== "held") throw new HeldError(409, `This email was already ${h.status}.`);
  const clean = note?.trim().slice(0, 500) || null;
  await db
    .update(intakeHeldTable)
    .set({ status: "rejected", reviewedBy: who(a), reviewedAt: new Date(), reviewNote: clean })
    .where(and(eq(intakeHeldTable.id, id), eq(intakeHeldTable.status, "held")));
  await db.insert(activityTable).values({
    actor: who(a),
    actorId: a.userId,
    description: `Rejected held email "${h.subject}" from ${h.fromAddress}${clean ? `: ${clean}` : ""}`,
    entityType: "intake",
    entityId: id,
    source: "staff",
    action: "intake.rejected",
    details: { from: h.fromAddress, poNumbers: h.poNumbers },
  });
  return view({ ...h, status: "rejected", reviewedBy: who(a), reviewedAt: new Date(), reviewNote: clean });
}
