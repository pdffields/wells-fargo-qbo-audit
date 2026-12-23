#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 50 * 1024 * 1024;
const BANK_NAME = "Wells Fargo";
const EXPECTED_INTU_BID = "3000";
const REQUIRE_CREDIT_CARD = false;

function parseCents(raw) {
  const s = String(raw ?? "").trim().replace(/,/g, "");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const neg = s.startsWith("-");
  const clean = s.replace(/^[+-]/, "");
  const [wholePart, fracPart = ""] = clean.split(".");
  if (fracPart.length > 4) return null;
  const padded = (fracPart + "00").slice(0, 2);
  const cents = BigInt(wholePart || "0") * 100n + BigInt(padded);
  return neg ? -cents : cents;
}

function formatCents(cents) {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  return `${neg ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

function tagVal(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([^<\r\n]+)`, "i"));
  return m ? m[1].trim() : null;
}

export function auditBankQbo(text) {
  const issues = [];
  const warnings = [];
  const hasOfxHeader = /OFXHEADER\s*:\s*100/i.test(text);
  const intuBid = tagVal(text, "INTU\\.BID");
  const isCreditCard = /<CREDITCARDMSGSRSV1>/i.test(text) && /<CCSTMTRS>/i.test(text);
  const isBank = /<BANKMSGSRSV1>/i.test(text) && /<STMTRS>/i.test(text);

  if (!hasOfxHeader) issues.push("Missing OFXHEADER:100 header required by QuickBooks Web Connect (OL-222).");
  if (!intuBid) {
    issues.push(`Missing <INTU.BID> tag (expected ${EXPECTED_INTU_BID} for ${BANK_NAME}).`);
  } else if (intuBid !== EXPECTED_INTU_BID) {
    warnings.push(`INTU.BID is ${intuBid}; standard ${BANK_NAME} Web Connect BID is ${EXPECTED_INTU_BID}.`);
  }
  if (REQUIRE_CREDIT_CARD && !isCreditCard) {
    issues.push(`${BANK_NAME} card statements must use <CREDITCARDMSGSRSV1>/<CCSTMTRS> instead of bank checking blocks.`);
  }
  if (!isCreditCard && !isBank) {
    issues.push("Missing <BANKMSGSRSV1>/<STMTRS> or <CREDITCARDMSGSRSV1>/<CCSTMTRS> container.");
  }

  const blockRe = /<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>|<\/BANKTRANLIST>))/gi;
  const seenFitids = new Set();
  let txCount = 0;
  let duplicateFitids = 0;
  let unescapedAmpersands = 0;
  let longNames = 0;
  let invalidDates = 0;
  let invalidAmounts = 0;
  let positiveCount = 0;
  let negativeCount = 0;
  let netCents = 0n;

  for (const m of text.matchAll(blockRe)) {
    const body = m[1];
    txCount++;
    const fitid = tagVal(body, "FITID");
    const dt = tagVal(body, "DTPOSTED");
    const amtRaw = tagVal(body, "TRNAMT");
    const name = tagVal(body, "NAME") || "";
    const memo = tagVal(body, "MEMO") || "";

    if (!fitid) issues.push(`Transaction #${txCount} is missing FITID.`);
    else if (seenFitids.has(fitid)) duplicateFitids++;
    else seenFitids.add(fitid);

    if (!dt || !/^\d{8}/.test(dt)) invalidDates++;
    if (name.length > 32) longNames++;
    if (/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/i.test(name) || /&(?!(?:amp|lt|gt|quot|apos|#\d+);)/i.test(memo)) {
      unescapedAmpersands++;
    }

    const cents = parseCents(amtRaw);
    if (cents === null) {
      invalidAmounts++;
    } else {
      netCents += cents;
      if (cents > 0n) positiveCount++;
      else if (cents < 0n) negativeCount++;
    }
  }

  if (txCount === 0) issues.push("No <STMTTRN> transaction blocks found.");
  if (duplicateFitids > 0) issues.push(`Found ${duplicateFitids} duplicate FITID entries (QuickBooks will silently skip duplicates).`);
  if (invalidAmounts > 0) issues.push(`Found ${invalidAmounts} transactions with invalid TRNAMT values.`);
  if (invalidDates > 0) issues.push(`Found ${invalidDates} transactions with invalid DTPOSTED dates (expected YYYYMMDD).`);
  if (unescapedAmpersands > 0) issues.push(`Found ${unescapedAmpersands} unescaped & characters in NAME/MEMO (triggers QuickBooks OL-222).`);
  if (longNames > 0) warnings.push(`Found ${longNames} NAME fields longer than 32 characters (QuickBooks truncates NAME at 32 chars).`);
  if (REQUIRE_CREDIT_CARD && txCount >= 3 && positiveCount > negativeCount) {
    warnings.push("Most credit card transactions are positive; QuickBooks expects charges as negative (-) and payments as positive (+).");
  }

  return {
    ok: issues.length === 0,
    bank: BANK_NAME,
    expectedIntuBid: EXPECTED_INTU_BID,
    intuBid,
    container: isCreditCard ? "CREDITCARDMSGSRSV1" : (isBank ? "BANKMSGSRSV1" : "UNKNOWN"),
    transactions: txCount,
    duplicateFitids,
    unescapedAmpersands,
    longNames,
    positiveCount,
    negativeCount,
    netChange: formatCents(netCents),
    issues,
    warnings,
  };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    console.log("Usage: node cli.mjs <statement.qbo> [--json]");
    console.log("Browser converter: https://www.pdffields.com/wells-fargo-statement-to-qbo");
    process.exit(0);
  }
  const filePath = args.find((a) => !a.startsWith("-"));
  const asJson = args.includes("--json");
  if (!filePath) {
    console.error("Error: missing .qbo file path.");
    process.exit(2);
  }
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_BYTES) {
    console.error(`Error: file exceeds ${MAX_BYTES} bytes limit.`);
    process.exit(2);
  }
  const report = auditBankQbo(fs.readFileSync(filePath, "utf8"));
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`File: ${path.basename(filePath)} | Bank: ${report.bank} | Status: ${report.ok ? "PASS" : "FAIL"}`);
    console.log(`INTU.BID: ${report.intuBid || "missing"} (expected ${report.expectedIntuBid}) | Container: ${report.container} | Tx: ${report.transactions} | Net: ${report.netChange}`);
    for (const err of report.issues) console.log(`ERROR: ${err}`);
    for (const w of report.warnings) console.log(`WARN: ${w}`);
  }
  process.exit(report.ok ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
