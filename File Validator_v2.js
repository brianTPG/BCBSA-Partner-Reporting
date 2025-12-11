/**
 * File Validator
 * Input:  recordId  (Quarterly Uploads)
 * Output: pass (boolean), error (string; empty when pass)
 * 
 * Updated features for v2:
 * Added handling for revenue, member savings, and admin fees comparison.
 * Added event logging into validation bit we ignore any parsing issues we account for in the execution
 * scripts like trimming values.
 * Updated handling of value sanitation parsing to handle extra spaces or other characters.
 * 
 * 
 */

const { recordId } = input.config();
const uploads = base.getTable("Quarterly Uploads");
const eventLog = base.getTable("Event Log");   // <-- added 12/10/2025
const ATT = "Attachments";

/******** LOGGING ********/
const LOG_TRIGGER = "Validation Script";
async function logError(message) {
  try {
    await eventLog.createRecordAsync({
      "Triggering Event": LOG_TRIGGER,
      "Error Type": "ERROR",
      "Related Record": recordId,
      "Message": message,
    });
  } catch (e) {
    // swallow logging failures (to avoid infinite recursion)
  }
}

/******** HELPERS ********/
const EXPECTED_HEADERS = [
  "PlanID",
  "State",
  "Legal Name",
  "Contract Spend / Revenue",
  "Units / Transactions",
  "Admin Fees",
  "Member Savings",
];

function norm(s) {
  return (s || "")
    .replace(/^\uFEFF/, "")
    .replace(/\u00A0/g, " ")
    .trim()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function splitCsvLine(line) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') { cur += '"'; i++; }
      else q = !q;
    } else if (ch === "," && !q) {
      out.push(cur); cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function utf8Decode(u8) {
  let s = "", i = 0;
  while (i < u8.length) {
    const c = u8[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xE0) { const c2 = u8[i++]; s += String.fromCharCode(((c & 0x1F) << 6) | (c2 & 0x3F)); }
    else if (c < 0xF0) { const c2 = u8[i++], c3 = u8[i++]; s += String.fromCharCode(((c & 0x0F) << 12) | ((c2 & 0x3F) << 6) | (c3 & 0x3F)); }
    else {
      const c2 = u8[i++], c3 = u8[i++], c4 = u8[i++];
      let cp = ((c & 0x07) << 18) | ((c2 & 0x3F) << 12) | ((c3 & 0x3F) << 6) | (c4 & 0x3F);
      cp -= 0x10000;
      s += String.fromCharCode(0xD800 + (cp >> 10));
      s += String.fromCharCode(0xDC00 + (cp & 0x3FF));
    }
  }
  if (s && s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  return s;
}

function num(val) {
  return parseFloat(
    (val || "")
      .replace(/\u00A0/g, " ")
      .replace(/[^0-9.-]/g, "")
      .trim()
  );
}

/******** MAIN ********/
async function main() {
  const rec = await uploads.selectRecordAsync(recordId);
  if (!rec) return fail("Invalid upload: the source record could not be found.");

  const atts = rec.getCellValue(ATT);
  if (!atts || atts.length === 0) return fail("Invalid upload: no file attached.");

  let resp;
  try { resp = await fetch(atts[0].url); }
  catch {
    return fail("Invalid upload: the file could not be downloaded.");
  }
  if (!resp.ok) return fail(`Invalid upload: download error (${resp.status}).`);

  let ab;
  try { ab = await resp.arrayBuffer(); }
  catch { return fail("Invalid upload: unreadable file."); }

  const u8 = new Uint8Array(ab);
  const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04;
  if (isZip) return fail("Invalid upload: Excel workbook detected.");

  const text = utf8Decode(u8);
  if (!text.trim()) return fail("Invalid upload: empty or unreadable text.");

  /******** HEADER VALIDATION ********/
  const headerLine = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")[0] || "";
  const rawHeaders = splitCsvLine(headerLine).map(s => s.replace(/^\uFEFF/, "").trim());
  const foundNorm = rawHeaders.map(norm);
  const expectedNorm = EXPECTED_HEADERS.map(norm);

  if (rawHeaders.length !== EXPECTED_HEADERS.length) {
    return fail(
`Incorrect headers: found ${rawHeaders.length} columns; expected ${EXPECTED_HEADERS.length}.
Expected:
${EXPECTED_HEADERS.join(", ")}
Received:
${rawHeaders.join(", ")}`
    );
  }

  const expSet = Object.create(null), fndSet = Object.create(null);
  expectedNorm.forEach(h => expSet[h] = true);
  foundNorm.forEach((h, i) => fndSet[h] = rawHeaders[i]);

  const missing = EXPECTED_HEADERS.filter((_, i) => !fndSet[expectedNorm[i]]);
  const extras  = rawHeaders.filter((_, i) => !expSet[foundNorm[i]]);

  if (missing.length || extras.length) {
    return fail(
      "Incorrect headers." +
      (missing.length ? ` Missing: ${missing.join(", ")}.` : "") +
      (extras.length ? ` Extra: ${extras.join(", ")}.` : "") +
      `\nExpected:\n${EXPECTED_HEADERS.join(", ")}\nReceived:\n${rawHeaders.join(", ")}`
    );
  }

  const orderIssues = [];
  for (let i = 0; i < expectedNorm.length; i++) {
    if (foundNorm[i] !== expectedNorm[i]) {
      orderIssues.push(`Column ${i + 1}: expected "${EXPECTED_HEADERS[i]}", found "${rawHeaders[i]}"`);
    }
  }
  if (orderIssues.length) {
    return fail(`Incorrect header order.\n${orderIssues.join("\n")}`);
  }

  /******** CONTENT VALIDATION ********/
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").slice(1);
  const issues = [];

  for (let i = 0; i < lines.length; i++) {
    const row = splitCsvLine(lines[i]);
    if (row.length !== EXPECTED_HEADERS.length) continue;

    const record = Object.fromEntries(EXPECTED_HEADERS.map((h, j) => [h, row[j].trim()]));

    if (!record["PlanID"]) continue;

    const rev = num(record["Contract Spend / Revenue"]);
    const fees = num(record["Admin Fees"]);
    const savings = num(record["Member Savings"]);

    if (isFinite(rev) && isFinite(fees) && rev <= fees) {
      issues.push(`Row ${i + 2}: Revenue (${rev}) must be greater than Admin Fees (${fees}).`);
    }

    if (isFinite(rev) && isFinite(savings) && rev <= savings) {
      issues.push(`Row ${i + 2}: Revenue (${rev}) must be greater than Member Savings (${savings}).`);
    }
  }

  if (issues.length) {
    const msg =
      `Invalid data detected:\n${issues.slice(0, 10).join("\n")}` +
      (issues.length > 10 ? `\n...and ${issues.length - 10} more` : "");

    await logError(msg);  
    return fail(msg);
  }

  output.set("pass", true);
  output.set("error", "");
}

async function fail(message) {
  await logError(message);
  output.set("pass", false);
  output.set("error", message);
}

await main();