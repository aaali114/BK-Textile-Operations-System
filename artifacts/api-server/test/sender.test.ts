import test from "node:test";
import assert from "node:assert/strict";
import { authVerdict, checkSender, senderPolicyFrom } from "../src/intake/sender";
import { fileRisk } from "../src/lib/downloads";

const policy = senderPolicyFrom(["buyer.com"], { IMAP_USER: "orders@bktextile.com", INTAKE_AUTH_SERVER: "mail.bktextile.com" } as NodeJS.ProcessEnv);

test("buyer domain, staff domain and subdomains are trusted", () => {
  assert.equal(checkSender("kazim@buyer.com", [], policy).trusted, true);
  assert.equal(checkSender("a@eu.buyer.com", [], policy).trusted, true);
  assert.equal(checkSender("akbar@bktextile.com", [], policy).trusted, true);
});

test("unknown domains and look-alikes are not trusted", () => {
  assert.equal(checkSender("someone@gmail.com", [], policy).trusted, false);
  assert.equal(checkSender("x@buyer.com.evil.net", [], policy).trusted, false);
  assert.equal(checkSender("x@notbuyer.com", [], policy).trusted, false);
  assert.equal(checkSender("", [], policy).trusted, false);
});

test("only our own server's authentication header is believed", () => {
  const forged = ["evil.example; dmarc=pass header.from=buyer.com"];
  assert.equal(authVerdict(forged, "buyer.com", "mail.bktextile.com"), "unknown");
  assert.equal(authVerdict(["mail.bktextile.com; dmarc=pass header.from=buyer.com"], "buyer.com", "mail.bktextile.com"), "pass");
  assert.equal(authVerdict(["mail.bktextile.com; dkim=pass header.d=buyer.com; spf=fail smtp.mailfrom=x@y.com"], "buyer.com", "mail.bktextile.com"), "pass");
  assert.equal(authVerdict(["mail.bktextile.com; dkim=pass header.d=other.com"], "buyer.com", "mail.bktextile.com"), "unknown");
  assert.equal(authVerdict(["mail.bktextile.com; dmarc=fail header.from=buyer.com"], "buyer.com", "mail.bktextile.com"), "fail");
  assert.equal(authVerdict(["mail.bktextile.com; spf=fail smtp.mailfrom=x@buyer.com; dkim=none"], "buyer.com", "mail.bktextile.com"), "fail");
  assert.equal(authVerdict(["mail.bktextile.com; dmarc=pass"], "buyer.com", null), "unknown");
});

test("a forged email from a trusted domain is not trusted", () => {
  const r = checkSender("kazim@buyer.com", ["mail.bktextile.com; dmarc=fail header.from=buyer.com"], policy);
  assert.equal(r.trusted, false);
  assert.match(r.reason!, /not really from buyer\.com/);
});

test("requiring authentication refuses unknown results", () => {
  const strict = senderPolicyFrom(["buyer.com"], { INTAKE_AUTH_SERVER: "mail.bktextile.com", INTAKE_REQUIRE_SENDER_AUTH: "true" } as NodeJS.ProcessEnv);
  assert.equal(checkSender("kazim@buyer.com", [], strict).trusted, false);
  assert.equal(checkSender("kazim@buyer.com", ["mail.bktextile.com; dmarc=pass header.from=buyer.com"], strict).trusted, true);
});

test("file risk", () => {
  assert.equal(fileRisk("PO 762171.xlsx"), "none");
  assert.equal(fileRisk("techpack.pdf"), "none");
  assert.equal(fileRisk("PO sheet.XLSM"), "macro");
  assert.equal(fileRisk("letter.docm"), "macro");
  assert.equal(fileRisk("invoice.pdf.exe"), "executable");
  assert.equal(fileRisk("run.js"), "executable");
  assert.equal(fileRisk("x.bin", "application/x-msdownload"), "executable");
});
