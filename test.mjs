import assert from "node:assert/strict";
import { auditBankQbo } from "./cli.mjs";

const goodQbo = "OFXHEADER:100\nDATA:OFXSGML\n<OFX>\n<SIGNONMSGSRSV1><SONRS><INTU.BID>3000</INTU.BID></SONRS></SIGNONMSGSRSV1>\n<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKTRANLIST>\n<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20261201</DTPOSTED><TRNAMT>2100.00</TRNAMT><FITID>B1</FITID><NAME>CLIENT WIRE</NAME></STMTTRN>\n<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261202</DTPOSTED><TRNAMT>-95.50</TRNAMT><FITID>B2</FITID><NAME>UTILITY BILL</NAME></STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>\n</OFX>";
const r1 = auditBankQbo(goodQbo);
assert.equal(r1.ok, true);
assert.equal(r1.intuBid, "3000");

const badAmp = goodQbo.replace("OFFICE DEPOT", "A&B OFFICE").replace("CLIENT WIRE", "A&B CLIENT");
const r2 = auditBankQbo(badAmp);
assert.equal(r2.ok, false);
assert.equal(r2.unescapedAmpersands, 1);

const r3 = auditBankQbo("<OFX></OFX>");
assert.equal(r3.ok, false);

console.log("wells-fargo-qbo-audit tests: 3/3 passed");
