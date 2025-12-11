/**
 * Quarterly Reporting Detail — Upsert
 * Input:  rowJSON (parsed CSV row), PartnerRecord, metadata fields
 * Output: Creates or updates a single Detail row
 * 
 * Updates for v2
 * - Removed event logging (now handled in validation stage).
 * - Execution errors will surface in Airtable automation logs.
 * - Updated numeric sanitation to normalize Unicode whitespace.
 * - Removed Abort/logging system for simpler, cleaner flow.
 */

const cfg = input.config();
const detailsTable = base.getTable("Quarterly Reporting Detail");

/* ---------- helpers ---------- */
function normalizeKey(k) {
  return (k || "")
    .replace(/^\uFEFF/, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// updated sanitization (Unicode-safe)
function toNumber(x, dflt = 0) {
  if (x === undefined || x === null) return dflt;

  let src = String(x)
    .replace(/\s+/gu, " ")   // normalize ALL Unicode whitespace
    .replace(/\u00A0/g, " ") // NBSP
    .trim();

  if (src === "") return dflt;

  // empty markers
  const empties = new Set(["-", "—", "–", "$-", "n/a", "na", "null", "undefined"]);
  if (empties.has(src.toLowerCase())) return dflt;

  // parentheses negatives
  let neg = false;
  if (/^\(\s*.+\s*\)$/.test(src)) {
    neg = true;
    src = src.slice(1, -1).trim();
  }

  // strip non-numeric characters
  let cleaned = src.replace(/[^0-9.\-]/g, "");
  if (!/[0-9]/.test(cleaned)) cleaned = "0";

  let num = parseFloat(cleaned);
  if (!Number.isFinite(num)) num = dflt;
  if (neg) num = -Math.abs(num);

  return num;
}

function getFieldSafe(table, name) {
  try { return table.getField(name); } catch { return null; }
}

function selectOrText(field, value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (field && field.type === "singleSelect") {
    return { name: value };
  }
  return value;
}

async function linkIfValid(field, id) {
  if (!field || !id) return undefined;
  if (field.type !== "multipleRecordLinks") return undefined;

  const linkedTableId = field.options?.linkedTableId;
  const linkedTable = base.tables.find(t => t.id === linkedTableId);
  if (!linkedTable) return undefined;

  const rec = await linkedTable.selectRecordAsync(id);
  if (!rec) return undefined;

  return [{ id }];
}

/* ---------- main ---------- */
(async () => {
  try {
    // parse row JSON safely
    let row = {};
    try { row = JSON.parse(cfg.rowJSON || "{}"); } catch { output.set("ok", false); return; }

    // partner record ID is required
    let partnerRecordId = null;
    if (Array.isArray(cfg.PartnerRecord) && cfg.PartnerRecord.length > 0) {
      partnerRecordId = cfg.PartnerRecord[0];
    } else if (typeof cfg.PartnerRecord === "string") {
      partnerRecordId = cfg.PartnerRecord;
    }

    if (!partnerRecordId) {
      output.set("ok", false);
      return;
    }

    const reportingYear    = String(cfg.ReportingYear ?? "");
    const reportingQuarter = String(cfg.ReportingQuarter ?? "");
    const reportingPeriod  = cfg.ReportingPeriod ?? "";
    const submittedDate    = cfg.SubmittedDate ?? null;
    const uploadRecordId   = cfg.UploadRecordId ?? cfg.uploadRecordId ?? null;

    // normalize CSV keys
    const nrow = {};
    for (const key in row) nrow[normalizeKey(key)] = row[key];

    // CSV values
    const planId  = String(nrow["planid"] || "").trim();
    const spend   = toNumber(nrow["contract spend/revenue"]);
    const units   = Math.round(toNumber(nrow["units/transactions"]));
    const fees    = toNumber(nrow["admin fees"]);
    const savings = toNumber(nrow["member savings"]);

    if (!planId) { output.set("ok", false); return; }

    // skip zeros
    if (spend === 0 && units === 0 && fees === 0 && savings === 0) {
      output.set("ok", true);
      return;
    }

    // Fields
    const fldPlan    = getFieldSafe(detailsTable, "Plan");
    const fldPartner = getFieldSafe(detailsTable, "Partner");
    const fldYear    = getFieldSafe(detailsTable, "Reporting Year");
    const fldQuarter = getFieldSafe(detailsTable, "Reporting Quarter");
    const fldUpload  = getFieldSafe(detailsTable, "Source Upload");

    // Payload (does not write computed fields)
    const updatePayload = {
      "Contract Spend/Revenue": spend,
      "Contract Units/Transaction Count": units,
      "Admin Fee Amount": fees,
      "Member Savings Amount": savings
    };

    if (submittedDate) updatePayload["Submitted Date"] = submittedDate;

    // Links
    const partnerCell = await linkIfValid(fldPartner, partnerRecordId);
    if (partnerCell) updatePayload["Partner"] = partnerCell;

    if (uploadRecordId) {
      const uploadCell = await linkIfValid(fldUpload, uploadRecordId);
      if (uploadCell) updatePayload["Source Upload"] = uploadCell;
    }

    // look up existing record by Plan+Partner+Period or Year+Quarter
    const rs = await detailsTable.selectRecordsAsync({
      fields: ["Plan", "Partner", "Reporting Period", "Reporting Year", "Reporting Quarter"]
    });

    const expectedPeriod =
      reportingPeriod ||
      (reportingYear && reportingQuarter ? `${reportingYear} ${reportingQuarter}` : "");

    let match = null;

    for (const rec of rs.records) {
      const samePlan = (rec.getCellValueAsString("Plan") || "") === planId;

      const partnerLinks = rec.getCellValue("Partner") || [];
      const samePartner = partnerLinks.some(l => l?.id === partnerRecordId);

      const periodVal  = rec.getCellValueAsString("Reporting Period")  || "";
      const yearVal    = rec.getCellValueAsString("Reporting Year")    || "";
      const quarterVal = rec.getCellValueAsString("Reporting Quarter") || "";

      const samePeriod = expectedPeriod && (periodVal === expectedPeriod);
      const sameYQ     = reportingYear && reportingQuarter &&
                         (yearVal === reportingYear && quarterVal === reportingQuarter);

      if (samePlan && samePartner && (samePeriod || sameYQ)) {
        match = rec;
        break;
      }
    }

    // update or insert
    if (match) {
      await detailsTable.updateRecordAsync(match.id, updatePayload);
    } else {
      const createPayload = {
        "Plan": selectOrText(fldPlan, planId),
        "Contract Spend/Revenue": spend,
        "Contract Units/Transaction Count": units,
        "Admin Fee Amount": fees,
        "Member Savings Amount": savings
      };

      if (partnerCell) createPayload["Partner"] = partnerCell;
      if (fldYear) createPayload["Reporting Year"] = selectOrText(fldYear, reportingYear);
      if (fldQuarter) createPayload["Reporting Quarter"] = selectOrText(fldQuarter, reportingQuarter);
      if (submittedDate) createPayload["Submitted Date"] = submittedDate;
      if (updatePayload["Source Upload"]) createPayload["Source Upload"] = updatePayload["Source Upload"];

      await detailsTable.createRecordAsync(createPayload);
    }

    output.set("ok", true);
  } catch (err) {
    output.set("ok", false);
  }
})();
