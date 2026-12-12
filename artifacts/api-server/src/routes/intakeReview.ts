import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  GetDownloadLogQueryParams,
  GetDownloadLogResponse,
  GetHeldEmailParams,
  GetHeldEmailResponse,
  ListHeldEmailsQueryParams,
  ListHeldEmailsResponse,
  RejectHeldEmailBody,
  RejectHeldEmailParams,
  RejectHeldEmailResponse,
  ReleaseHeldEmailBody,
  ReleaseHeldEmailParams,
  ReleaseHeldEmailResponse,
  SetBuyerDomainsBody,
  SetBuyerDomainsParams,
  SetBuyerDomainsResponse,
} from "@workspace/api-zod";
import { activityTable, buyersTable, db, downloadLogTable } from "@workspace/db";
import { accessFrom } from "../lib/access";
import { getHeld, HeldError, listHeld, rejectHeld, releaseHeld, type IntakeScope } from "../intake/held";
import type { BlobReader, BlobStore } from "../intake/run";
import { intakeScope, objectStorageBlobs } from "../intake/service";
import { IntakeConfigError } from "../intake/config";

/** The held-email review queue, buyers' email domains, and the download log. Access rules: lib/access.ts. */
export function createIntakeReviewRouter(blobs: BlobStore & BlobReader = objectStorageBlobs, scope: () => IntakeScope = intakeScope): IRouter {
  const router: IRouter = Router();
  const fail = (res: Response, e: unknown) => {
    if (e instanceof HeldError) return void res.status(e.status).json({ error: e.message });
    if (e instanceof IntakeConfigError) return void res.status(400).json({ error: e.message });
    throw e;
  };
  const bad = (res: Response, m: string) => void res.status(400).json({ error: m });

  router.get("/intake/held", async (req: Request, res: Response) => {
    const q = ListHeldEmailsQueryParams.safeParse(req.query);
    if (!q.success) return bad(res, q.error.message);
    res.json(ListHeldEmailsResponse.parse(await listHeld(q.data.status)));
  });
  router.get("/intake/held/:heldId", async (req, res) => {
    const p = GetHeldEmailParams.safeParse(req.params);
    if (!p.success) return bad(res, p.error.message);
    try {
      res.json(GetHeldEmailResponse.parse(await getHeld(p.data.heldId, blobs)));
    } catch (e) {
      fail(res, e);
    }
  });
  router.post("/intake/held/:heldId/release", async (req, res) => {
    const p = ReleaseHeldEmailParams.safeParse(req.params);
    const b = ReleaseHeldEmailBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return bad(res, "Invalid request");
    try {
      const summary = await releaseHeld(accessFrom(res)!, p.data.heldId, b.data.dryRun ?? false, blobs, scope());
      res.json(ReleaseHeldEmailResponse.parse(summary));
    } catch (e) {
      fail(res, e);
    }
  });
  router.post("/intake/held/:heldId/reject", async (req, res) => {
    const p = RejectHeldEmailParams.safeParse(req.params);
    const b = RejectHeldEmailBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return bad(res, "Invalid request");
    try {
      res.json(RejectHeldEmailResponse.parse(await rejectHeld(accessFrom(res)!, p.data.heldId, b.data.note ?? null)));
    } catch (e) {
      fail(res, e);
    }
  });

  // Buyers' email domains: mail from these domains may change orders automatically.
  router.put("/admin/buyers/:buyerId/domains", async (req, res) => {
    const p = SetBuyerDomainsParams.safeParse(req.params);
    const b = SetBuyerDomainsBody.safeParse(req.body);
    if (!p.success || !b.success) return bad(res, "Give a list of email domains, e.g. [\"buyer.com\"].");
    const domains = [...new Set(b.data.emailDomains.map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];
    const badOne = domains.find((d) => !/^(?=.{3,253}$)([a-z0-9](-?[a-z0-9])*\.)+[a-z]{2,}$/.test(d));
    if (badOne) return bad(res, `"${badOne}" is not an email domain (example: spartanapparel.com).`);
    const [before] = await db.select().from(buyersTable).where(eq(buyersTable.id, p.data.buyerId));
    if (!before) return void res.status(404).json({ error: "Buyer not found" });
    const [after] = await db.update(buyersTable).set({ emailDomains: domains }).where(eq(buyersTable.id, p.data.buyerId)).returning();
    const a = accessFrom(res)!;
    await db.insert(activityTable).values({
      actor: a.name || a.email || a.userId,
      actorId: a.userId,
      description: `Email domains for ${before.name} (${before.abbreviation}): ${before.emailDomains.join(", ") || "none"} → ${domains.join(", ") || "none"}`,
      entityType: "buyer",
      entityId: before.id,
      source: "staff",
      action: "buyer.domains_changed",
      details: { changes: [{ field: "emailDomains", from: before.emailDomains, to: domains }] },
    });
    res.json(SetBuyerDomainsResponse.parse(after));
  });

  // Who downloaded what (administrators and deputies).
  router.get("/admin/download-log", async (req, res) => {
    const q = GetDownloadLogQueryParams.safeParse(req.query);
    if (!q.success) return bad(res, q.error.message);
    const where = and(q.data.orderId ? eq(downloadLogTable.orderId, q.data.orderId) : undefined, q.data.userId ? eq(downloadLogTable.userId, q.data.userId) : undefined);
    const rows = await db.select().from(downloadLogTable).where(where).orderBy(desc(downloadLogTable.at)).limit(Math.min(q.data.limit ?? 200, 1000));
    res.json(GetDownloadLogResponse.parse(rows));
  });

  return router;
}
