// CONFIGURATION
let config = input.config();
let recordId = config.recordId;
let table = base.getTable("Quarterly Uploads");
let record = await table.selectRecordAsync(recordId);

// SAFETY CHECKS
if (!record) {
    throw new Error("No record found.");
}
let attachmentField = "Attachments"; // Adjust if your field is named differently
let attachments = record.getCellValue(attachmentField);

if (!attachments || attachments.length === 0) {
    throw new Error("No file found in the attachment field.");
}

let fileUrl = attachments[0].url;

// FETCH CSV FILE
let response = await fetch(fileUrl);
if (!response.ok) {
    throw new Error(`Failed to fetch CSV file: ${response.status}`);
}
let csvText = await response.text();

// PARSE CSV FUNCTION
function parseCSV(csvText) {
    let lines = csvText.trim().split("\n");
    let headers = lines[0].split(",");
    let records = [];

    for (let i = 1; i < lines.length; i++) {
        let values = lines[i].split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/); // handles commas in quoted fields
        let record = {};
        for (let j = 0; j < headers.length; j++) {
            record[headers[j].trim()] = values[j]?.replace(/^"|"$/g, "").trim();
        }
        records.push(record);
    }
    return records;
}

let parsedRecords = parseCSV(csvText);

// HELPER: Safe parse float
function toNumber(value) {
    let num = parseFloat(value.replace(/,/g, ""));
    return isNaN(num) ? 0 : num;
}

// INITIALIZE TOTALS
let totalRevenue = 0;
let totalUnits = 0;
let totalAdminFees = 0;
let totalSavings = 0;

// FILTER OUT EMPTY ROWS
parsedRecords = parsedRecords.filter(rec => {
    const spend = toNumber(rec["Contract Spend/Revenue"] || "0");
    const units = toNumber(rec["Contract Units/Transactions"] || "0");
    const fees = toNumber(rec["Admin Fee Amount"] || "0");
    const savings = toNumber(rec["Member Savings Amount"] || "0");

    return !(spend === 0 && units === 0 && fees === 0 && savings === 0);
});

// SUM THE FIELDS
for (let rec of parsedRecords) {
    totalRevenue += toNumber(rec["Contract Spend/Revenue"] || "0");
    totalUnits += toNumber(rec["Contract Units/Transactions"] || "0");
    totalAdminFees += toNumber(rec["Admin Fee Amount"] || "0");
    totalSavings += toNumber(rec["Member Savings Amount"] || "0");
}

// OUTPUT TOTALS
output.set("TotalRevenue", totalRevenue);
output.set("TotalUnits", totalUnits);
output.set("TotalAdminFees", totalAdminFees);
output.set("TotalSavings", totalSavings);
