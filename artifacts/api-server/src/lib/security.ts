import type { CorsOptions } from "cors";
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from "express";
import { getAuth } from "@clerk/express";
import { rateLimit, type Options } from "express-rate-limit";
import helmet from "helmet";
import { logger } from "./logger";

/**
 * Web addresses (origins) allowed to call the API from a browser, besides the
 * app's own address. The screens and the API share one address, so normally
 * nothing else is needed. Set ALLOWED_ORIGINS (comma separated, e.g.
 * "https://app.bktextile.com") only for an extra address that must reach it.
 * Replit's own addresses (REPLIT_DOMAINS, REPLIT_DEV_DOMAIN) are added automatically.
 */
export function allowedOrigins(env = process.env): Set<string> {
  const hosts = [...(env.REPLIT_DOMAINS ?? "").split(","), env.REPLIT_DEV_DOMAIN ?? ""].map((h) => h.trim()).filter(Boolean);
  const extra = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);
  return new Set([...hosts.map((h) => `https://${h}`), ...extra].map((o) => o.toLowerCase()));
}

/** The address the browser used to reach us (first X-Forwarded-Host, else Host). */
function publicHost(req: Request): string | null {
  const fwd = req.headers["x-forwarded-host"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  return (first || req.headers.host || "").toLowerCase() || null;
}

function originOf(req: Request): string | null {
  const origin = req.headers.origin;
  if (origin && origin !== "null") return origin.toLowerCase();
  if (origin === "null") return "null";
  const referer = req.headers.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin.toLowerCase();
  } catch {
    return "null";
  }
}

function sameSite(origin: string, req: Request, allowed: Set<string>): boolean {
  if (allowed.has(origin)) return true;
  try {
    return new URL(origin).host === publicHost(req);
  } catch {
    return false;
  }
}

/** CORS: only listed origins get cross-origin access (with sign-in cookies). Everyone else gets none. */
export function corsOptions(allowed = allowedOrigins()): CorsOptions {
  return {
    credentials: true,
    origin: (origin, cb) => cb(null, !!origin && allowed.has(origin.toLowerCase())),
  };
}

/**
 * Cross-site request protection: a request that changes something must come
 * from the app's own address (or a listed origin). Browsers always say where
 * a request comes from (Origin, else Referer), so a page on another site can
 * no longer act with a signed-in user's cookies. Requests with neither header
 * (not from a browser) are left to the sign-in check.
 */
export function originGuard(allowed = allowedOrigins()): RequestHandler {
  const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
  return (req: Request, res: Response, next: NextFunction) => {
    if (SAFE.has(req.method)) return next();
    const origin = originOf(req);
    if (origin === null || sameSite(origin, req, allowed)) return next();
    logger.warn({ origin, method: req.method, path: req.path }, "Blocked a cross-site request");
    res.status(403).json({ error: "This request did not come from the BK Textile app.", code: "cross_site_blocked" });
  };
}

/**
 * Security headers on every API response: no MIME sniffing, no framing,
 * HTTPS only (HSTS), no referrer leakage, a deny-all content policy (API
 * responses are data, never pages). Routes that show a file inline set their
 * own stricter sandbox policy.
 */
export function securityHeaders(): RequestHandler {
  return helmet({
    contentSecurityPolicy: { useDefaults: false, directives: { "default-src": ["'none'"], "frame-ancestors": ["'none'"] } },
    crossOriginResourcePolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: { maxAge: 31536000, includeSubDomains: false },
  });
}

/** Rate-limit key: the signed-in user when known (so people behind one office IP don't share a limit), else the client address. */
function limitKey(req: Request): string {
  try {
    const userId = getAuth(req).userId;
    if (userId) return `user:${userId}`;
  } catch {
    // no Clerk session on this request
  }
  return `ip:${req.ip ?? "unknown"}`;
}

function limiter(windowMinutes: number, max: number, what: string): RequestHandler {
  const options: Partial<Options> = {
    windowMs: windowMinutes * 60_000,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: limitKey,
    // the key is the user, or req.ip as set by Express; nothing reads X-Forwarded-For directly
    validate: { xForwardedForHeader: false, trustProxy: false, keyGeneratorIpFallback: false },
    handler: (req, res) => {
      logger.warn({ key: limitKey(req), path: req.path, what }, "Rate limit reached");
      res.status(429).json({ error: `Too many ${what} in a short time. Please wait a few minutes and try again.`, code: "rate_limited" });
    },
  };
  return rateLimit(options);
}

/**
 * Request limits (per user, or per address before sign-in). Generous for
 * normal office use, including screens that refresh every 30 seconds; they
 * stop scripts and runaway loops. Kept in memory: one server, so that is
 * enough; they reset when the server restarts.
 */
export const rateLimits = {
  /** every API request */
  general: limiter(5, 1000, "requests"),
  /** uploads: email (.eml), order files */
  uploads: limiter(15, 60, "uploads"),
  /** reading the mailbox, re-applying emails */
  intake: limiter(15, 20, "mailbox runs"),
  /** approvals, deletions for good, user and access changes */
  sensitive: limiter(15, 60, "changes of this kind"),
};

/** Paths (under /api) that get the stricter limits, by method. */
export function sensitiveLimits(): RequestHandler {
  const rules: [string, RegExp, RequestHandler][] = [
    ["POST", /^\/orders\/[^/]+\/emails\/?$/, rateLimits.uploads],
    ["POST", /^\/orders\/[^/]+\/files\/upload-url$/, rateLimits.uploads],
    ["POST", /^\/admin\/intake\/run$/, rateLimits.intake],
    ["POST", /^\/admin\/orders\/[^/]+\/reapply-emails$/, rateLimits.intake],
    ["POST", /^\/intake\/held\/[^/]+\/release$/, rateLimits.intake],
    ["POST", /^\/orders\/[^/]+\/documents\/[^/]+\/approve$/, rateLimits.sensitive],
    ["DELETE", /^\/admin\/bin\//, rateLimits.sensitive],
    ["PUT", /^\/admin\/users\//, rateLimits.sensitive],
    ["POST", /^\/admin\/users\//, rateLimits.sensitive],
    ["PUT", /^\/admin\/(invoice-counter|orders\/[^/]+\/invoice)$/, rateLimits.sensitive],
  ];
  return (req, res, next) => {
    const hit = rules.find(([m, re]) => m === req.method && re.test(req.path));
    return hit ? hit[2](req, res, next) : next();
  };
}

/**
 * Last-resort error handler: people see a plain message, never a stack trace,
 * database error or file path. The details go to the server log only.
 */
export const safeErrorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const e = err as { status?: number; statusCode?: number; type?: string; expose?: boolean; message?: string };
  const status = e.status ?? e.statusCode ?? 500;
  if (status === 413) {
    res.status(413).json({ error: "That is too large to send." });
    return;
  }
  if (status >= 400 && status < 500) {
    // the request itself was unreadable (bad JSON, bad compression or encoding): the sender's problem, not a server fault
    if (!res.headersSent) res.status(status).json({ error: "The request could not be read." });
    return;
  }
  logger.error({ err, method: req.method, path: req.path }, "Unhandled error");
  if (res.headersSent) return;
  res.status(500).json({ error: "Something went wrong on the server. Please try again; if it keeps happening, tell the administrator." });
};
