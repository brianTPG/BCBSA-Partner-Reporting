/**
 * Create Summary from a file upload.
 * Input:  recordId  (Quarterly Uploads)
 * Output: Value totals for data inputs.
 * 
 * Updates for v2
 * Removed error logging since it is handled in validation now.
 * Execution errors will show in Airtable logs.
 * Updated Sanitation parsing for extra spaces and unicode characters.
 * 
 */

/******** CONFIG ********/
const { recordId } = input.config();
const table = base.getTable("Quarterly Uploads");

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

function normalizeHeader(h) {
  return (h || "")
    .replace(/^\uFEFF/, "")
    .replace(/\u00A0/g, " ")
    .trim()
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function splitCsvLine(line) {
  const out = [];
  let cur = "", inQ = false;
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

function utf8Decode(bytes) {
  let out = "", i = 0;
  while (i < bytes.length) {
    const c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xE0) { const c2 = bytes[i++]; out += String.fromCharCode(((c & 0x1F) << 6) | (c2 & 0x3F)); }
    else if (c < 0xF0) { const c2 = bytes[i++], c3 = bytes[i++]; out += String.fromCharCode(((c & 0x0F) << 12) | ((c2 & 0x3F) << 6) | (c3 & 0x3F)); }
    else {
      const c2 = bytes[i++], c3 = bytes[i++], c4 = bytes[i++]; 
      let cp = ((c & 0x07) << 18) | ((c2 & 0x3F) << 12) | ((c3 & 0x3F) << 6) | (c4 & 0x3F);
      cp -= 0x10000;
      out += String.fromCharCode(0xD800 + (cp >> 10));
      out += String.fromCharCode(0xDC00 + (cp & 0x3FF));
    }
  }
  if (out && out.charCodeAt(0) === 0xFEFF) out = out.slice(1);
  return out;
}

/******** IMPROVED NUMERIC SANITIZATION ********/
function toNumberOrZero(raw) {
  let src = (raw ?? "")
    .toString()
    .replace(/\s+/gu, " ")   // normalize ALL unicode whitespace
    .replace(/\u00A0/g, " ") // extra safety for NBSP
    .trim();

  if (src === "") return 0;

  const empties = new Set(["-", "—", "–", "$-", "n/a", "na", "null", "undefined"]);
  if (empties.has(src.toLowerCase())) return 0;

  // parentheses negatives: (1,200.00)
  let neg = false;
  if (/^\(\s*.*\s*\)$/.test(src)) {
    neg = true;
    src = src.slice(1, -1).trim();
  }

  // keep only digits, dot, dash
  let cleaned = src.replace(/[^0-9.\-]/g, "");
  if (cleaned === "" || !/[0-9]/.test(cleaned)) cleaned = "0";

  let num = parseFloat(cleaned);
  if (isNaN(num)) num = 0;
  if (neg) num = -Math.abs(num);

  return num;
}

/******** MAIN ********/
async function main() {
  // 1) Get record
  const rec = await table.selectRecordAsync(recordId);
  if (!rec) { output.set("ok", false); return; }

  // 2) Get attachment (validator ensures correctness)
  const attachments = rec.getCellValue("Attachments");
  if (!attachments?.length) { output.set("ok", false); return; }
  const file = attachments[0];

  // 3) Fetch and decode
  let resp;
  try { resp = await fetch(file.url); }
  catch { output.set("ok", false); return; }
  if (!resp.ok) { output.set("ok", false); return; }

  let ab;
  try { ab = await resp.arrayBuffer(); }
  catch { output.set("ok", false); return; }

  const csvText = utf8Decode(new Uint8Array(ab));
  if (!csvText?.trim()) { output.set("ok", false); return; }

  // 4) Parse header
  const lines = csvText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (!lines.length) { output.set("ok", false); return; }

  const headerCells = splitCsvLine(lines[0]).map(h => h.replace(/^\uFEFF/, "").trim());
  const headerNorm = headerCells.map(normalizeHeader);

  function idxOf(name) {
    const n = normalizeHeader(name);
    return headerNorm.indexOf(n);
  }

  const idxPlan    = idxOf("PlanID");
  const idxSpend   = idxOf("Contract Spend / Revenue");
  const idxUnits   = idxOf("Units / Transactions");
  const idxFees    = idxOf("Admin Fees");
  const idxSavings = idxOf("Member Savings");

  // If headers missing, fail silently
  if (idxPlan < 0 || idxSpend < 0 || idxUnits < 0 || idxFees < 0 || idxSavings < 0) {
    output.set("ok", false);
    return;
  }

  // 5) Process rows
  let totalRevenue = 0, totalUnits = 0, totalAdminFees = 0, totalSavings = 0;

  for (let r = 1; r < lines.length; r++) {
    const rawLine = lines[r];
    if (!rawLine || rawLine.trim() === "") continue;

    const cells = splitCsvLine(rawLine).map(v => (v ?? "").replace(/^"|"$/g, "").trim());
    const plan = (cells[idxPlan] || "").trim();

    // Skip blank PlanID rows and FEP
    if (!plan) continue;
    if (plan.toUpperCase() === "FEP") continue;

    const spend   = toNumberOrZero(cells[idxSpend]);
    const units   = toNumberOrZero(cells[idxUnits]);
    const fees    = toNumberOrZero(cells[idxFees]);
    const savings = toNumberOrZero(cells[idxSavings]);

    // Skip all-zero rows
    if (spend === 0 && units === 0 && fees === 0 && savings === 0) continue;

    totalRevenue   += spend;
    totalUnits     += units;
    totalAdminFees += fees;
    totalSavings   += savings;
  }

  // 6) Output
  output.set("TotalRevenue", Number(totalRevenue.toFixed(2)));
  output.set("TotalUnits", Number(totalUnits));
  output.set("TotalAdminFees", Number(totalAdminFees.toFixed(2)));
  output.set("TotalSavings", Number(totalSavings.toFixed(2)));
  output.set("ok", true);
}

/******** RUN ********/
try {
  await main();
} catch {
  output.set("ok", false);
}
