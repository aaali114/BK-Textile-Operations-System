/**
 * Is an email from a sender we trust to change orders automatically?
 *
 * Trusted = the From address is on a trusted domain (a buyer's email domain,
 * or a domain in INTAKE_TRUSTED_DOMAINS; the orders mailbox's own domain is
 * always included so staff forwards keep working) AND our own mail server did
 * not report the message as forged.
 *
 * "Our own mail server" is identified by INTAKE_AUTH_SERVER: the name it
 * writes at the start of its Authentication-Results header (e.g.
 * "mail.bktextile.com"). Only that header is believed; one written by anyone
 * else (a sender can add a fake "dmarc=pass") is ignored. Without the setting,
 * authenticity is "unknown" and only the domain is checked.
 * INTAKE_REQUIRE_SENDER_AUTH=true additionally requires a "pass".
 *
 * Untrusted mail never changes data on its own: an email about an existing
 * order is linked as "needs review"; one that would create a new order is held
 * in the review queue (bk_intake_held) instead, so no invoice number is used.
 */
export type SenderAuth = "pass" | "fail" | "unknown";
export type SenderCheck = { trusted: boolean; domain: string; domainTrusted: boolean; auth: SenderAuth; reason: string | null };
export type SenderPolicy = {
  trustedDomains: string[];
  authServer: string | null;
  requireAuth: boolean;
};

/** Trust everything (manual uploads and released held emails: a person already decided). */
export const TRUST_ALL: SenderPolicy = { trustedDomains: ["*"], authServer: null, requireAuth: false };

const domainOf = (address: string) => (address.split("@")[1] ?? "").trim().toLowerCase();
const onDomain = (domain: string, list: string[]) => list.some((d) => d === "*" || domain === d || domain.endsWith(`.${d}`));

/** The verdict from our own server's Authentication-Results header, aligned with the From domain. */
export function authVerdict(headers: string[], fromDomain: string, authServer: string | null): SenderAuth {
  if (!authServer) return "unknown";
  const ours = headers.map((h) => h.replace(/\s+/g, " ").trim()).find((h) => h.split(";")[0]!.trim().toLowerCase() === authServer.toLowerCase());
  if (!ours) return "unknown";
  const parts = ours.split(";").slice(1).map((p) => p.trim().toLowerCase());
  const result = (method: string) => parts.find((p) => p.startsWith(`${method}=`));
  const value = (p: string | undefined) => p?.split(/[\s=]/)[1] ?? null;
  const aligned = (p: string | undefined, key: string) => {
    const m = p?.match(new RegExp(`${key}=([^\\s;]+)`));
    const d = m?.[1]?.replace(/^.*@/, "") ?? null;
    return !!d && (d === fromDomain || fromDomain.endsWith(`.${d}`) || d.endsWith(`.${fromDomain}`));
  };
  const dmarc = value(result("dmarc"));
  if (dmarc === "pass") return "pass";
  if (dmarc === "fail") return "fail";
  const dkim = result("dkim");
  const spf = result("spf");
  if ((value(dkim) === "pass" && aligned(dkim, "header\\.d")) || (value(spf) === "pass" && aligned(spf, "smtp\\.mailfrom"))) return "pass";
  if (["fail", "softfail"].includes(value(spf) ?? "") && ["fail", "none", null].includes(value(dkim))) return "fail";
  return "unknown";
}

export function checkSender(fromAddress: string, authResults: string[], policy: SenderPolicy): SenderCheck {
  const domain = domainOf(fromAddress);
  const domainTrusted = !!domain && onDomain(domain, policy.trustedDomains);
  const auth = policy.trustedDomains.includes("*") ? "pass" : authVerdict(authResults, domain, policy.authServer);
  let reason: string | null = null;
  if (!domainTrusted) reason = `sender ${fromAddress || "unknown"} is not on a known buyer or trusted domain`;
  else if (auth === "fail") reason = `the mail server reports this email as not really from ${domain} (SPF/DKIM/DMARC failed)`;
  else if (policy.requireAuth && auth !== "pass") reason = `the sender's domain could not be verified (no SPF/DKIM/DMARC pass)`;
  return { trusted: reason === null, domain, domainTrusted, auth, reason };
}

/** The policy from settings plus the buyers' email domains. */
export function senderPolicyFrom(buyerDomains: string[], env = process.env): SenderPolicy {
  const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  const mailboxDomain = domainOf(env.IMAP_USER ?? "");
  return {
    trustedDomains: [...new Set([...buyerDomains.map((d) => d.toLowerCase()), ...list(env.INTAKE_TRUSTED_DOMAINS), ...(mailboxDomain ? [mailboxDomain] : [])])],
    authServer: env.INTAKE_AUTH_SERVER?.trim() || null,
    requireAuth: /^(1|true|yes|on)$/i.test(env.INTAKE_REQUIRE_SENDER_AUTH ?? ""),
  };
}
