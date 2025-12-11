/**
 * Create Details from a file upload.
 * Input:  recordId  (Quarterly Uploads), Partner Record.
 * Output: ParsedRecords array + metadata for loop automation.
 * 
 * Updates for v2
 * - Removed error logging since validation handles all data/file issues.
 * - Execution errors will appear in Airtable automation logs.
 * - Updated sanitization to normalize Unicode whitespace and extra spaces.
 * - Removed Abort/logging system, simplified failure handling.
 */

// ====================== CONFIG ======================
const { recordId, PartnerRecord: partnerRecordList } = input.config();
const table = base.getTable("Quarterly Uploads");

// ====================== CSV HELPERS =================
const EXPECTED_HEADERS = [
  "PlanID",
  "State",
  "Legal Name",
  "Contract Spend / Revenue",
  "Units / Transactions",
  "Admin Fees",
  "Member Savings",
];

function normalizeHeader(h) {
  return (h || "")
    .replace(/^\uFEFF/, "")
    .replace(/\u00A0/g, " ")
    .trim()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .toLowerCase();
}
const EXPECTED_NORM = EXPECTED_HEADERS.map(normalizeHeader);

// quote-aware CSV split
function splitCsvLine(line) {
  const out = []; let cur = ""; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else { inQ = !inQ; }
    } else if (ch === "," && !inQ) {
      out.push(cur); cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

// minimal UTF-8 decode (TextDecoder not available)
function utf8Decode(u8) {
  let s = "", i = 0;
  while (i < u8.length) {
    const c = u8[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xE0) {
      const c2 = u8[i++]; 
      s += String.fromCharCode(((c & 0x1F) << 6) | (c2 & 0x3F));
    }
    else if (c < 0xF0) {
      const c2 = u8[i++], c3 = u8[i++];
      s += String.fromCharCode(((c & 0x0F) << 12) | ((c2 & 0x3F) << 6) | (c3 & 0x3F));
    }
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

// ====================== NUMERIC SANITIZATION (UPDATED) ======================
function toNumberOrZero(raw) {
  let src = (raw ?? "")
    .toString()
    .replace(/\s+/gu, " ")   // normalize ALL Unicode whitespace
    .replace(/\u00A0/g, " ") // additional NBSP handling
    .trim();

  if (src === "") return { num: 0, normalized: "0" };

  const empties = new Set([
    "-", "—", "–", "$-", "$ —", "$ — ", "n/a", "na", "null", "undefined", "$ -"
  ]);
  if (empties.has(src.toLowerCase())) return { num: 0, normalized: "0" };

  // parentheses negatives: (1,200.00)
  let neg = false;
  if (/^\(\s*.*\s*\)$/.test(src)) {
    neg = true;
    src = src.slice(1, -1).trim();
  }

  // keep only digits, dot, and dash
  let cleaned = src.replace(/[^0-9.\-]/g, "");
  if (!/[0-9]/.test(cleaned)) cleaned = "0";

  let num = parseFloat(cleaned);
  if (isNaN(num)) num = 0;
  if (neg) num = -Math.abs(num);

  return { num, normalized: String(num) };
}

function parseCSV(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (!lines.length) return [];

  const headerCells = splitCsvLine(lines[0]).map(h => h.replace(/^\uFEFF/, "").trim());
  const headerNorm  = headerCells.map(normalizeHeader);

  const indexByNorm = new Map();
  headerNorm.forEach((n, idx) => indexByNorm.set(n, idx));

  const records = [];
  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine || rawLine.trim() === "") continue;

    const cells = splitCsvLine(rawLine).map(v => v.trim());
    const row = {};

    for (let k = 0; k < EXPECTED_HEADERS.length; k++) {
      const norm = EXPECTED_NORM[k];
      const idx = indexByNorm.get(norm);
      row[EXPECTED_HEADERS[k]] = (cells[idx] ?? "").replace(/^"|"$/g, "").trim();
    }

    records.push({ _rowIndex: i + 1, ...row });
  }

  return records;
}

// ====================== MAIN ==============================
async function main() {
  const record = await table.selectRecordAsync(recordId);
  if (!record) { output.set("ok", false); return; }

  if (!partnerRecordList || partnerRecordList.length === 0) {
    output.set("ok", false);
    return;
  }

  const attachments = record.getCellValue("Attachments");
  if (!attachments || attachments.length === 0) {
    output.set("ok", false);
    return;
  }

  const fileUrl = attachments[0].url;

  // fetch + decode
  let resp;
  try { resp = await fetch(fileUrl); }
  catch { output.set("ok", false); return; }
  if (!resp.ok) { output.set("ok", false); return; }

  let ab;
  try { ab = await resp.arrayBuffer(); }
  catch { output.set("ok", false); return; }

  const csvText = utf8Decode(new Uint8Array(ab));
  if (!csvText || !csvText.trim()) {
    output.set("ok", false);
    return;
  }

  // parse → sanitize → filter
  const rawRows = parseCSV(csvText);

  const NUMERIC_FIELDS = [
    "Contract Spend / Revenue",
    "Units / Transactions",
    "Admin Fees",
    "Member Savings",
  ];

  const outRows = [];

  for (const r of rawRows) {
    const plan = (r["PlanID"] || "").trim();
    if (!plan) continue;
    if (plan.toUpperCase() === "FEP") continue;

    const out = { ...r };
    const snapshot = {};

    for (const f of NUMERIC_FIELDS) {
      const { num, normalized } = toNumberOrZero(out[f]);
      out[f] = normalized;
      snapshot[f] = num;
    }

    const allZero = NUMERIC_FIELDS.every(f => (snapshot[f] || 0) === 0);
    if (allZero) continue;

    outRows.push(out);
  }

  // output record array for loop automation
  output.set("ParsedRecords", outRows.map(r => JSON.stringify(r)));
  output.set("PartnerRecord", partnerRecordList);
  output.set("PartnerId", record.getCellValueAsString("Partner"));
  output.set("ReportingPeriod", record.getCellValueAsString("Reporting Period"));
  output.set("ReportingYear", record.getCellValueAsString("Year"));
  output.set("ReportingQuarter", record.getCellValueAsString("Quarter"));
  output.set("SubmittedDate", record.getCellValue("Created Date"));
  output.set("UploadRecordId", record.id);
  output.set("ok", true);
}

// ====================== RUN ==============================
try {
  await main();
} catch {
  output.set("ok", false);
}
