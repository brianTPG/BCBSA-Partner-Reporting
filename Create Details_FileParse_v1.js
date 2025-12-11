// CONFIGURATION
let config = input.config();
let recordId = config.recordId; // ID of the record that triggered the automation
let table = base.getTable("Quarterly Uploads");
let record = await table.selectRecordAsync(recordId);

// SAFETY CHECKS
if (!record) {
    throw new Error("No record found.");
}

let expirationStatus = record.getCellValueAsString("Expiration Status");
if (expirationStatus !== "Active") {
    output.set("ParsedRecords", []);
    console.log("Skipping: Record is expired.");
    return;
}

// FETCH FILE URL
let attachmentField = "Attachments"; // Update if your field is named differently
let attachments = record.getCellValue(attachmentField);
if (!attachments || attachments.length === 0) {
    throw new Error("No file found in the attachment field.");
}

let fileUrl = attachments[0].url;

// FETCH CSV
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
        let values = lines[i].split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/); // handles quoted commas
        let record = {};
        for (let j = 0; j < headers.length; j++) {
            record[headers[j].trim()] = values[j]?.replace(/^"|"$/g, "").trim();
        }
        records.push(record);
    }

    return records;
}

let parsedRecords = parseCSV(csvText);

// FILTER OUT rows where all 4 fields are null or 0
parsedRecords = parsedRecords.filter(rec => {
    const spend = parseFloat((rec["Contract Spend/Revenue"] || "").replace(/,/g, ""));
    const units = parseInt((rec["Contract Units/Transactions"] || "").replace(/,/g, ""));
    const fees = parseFloat((rec["Admin Fee Amount"] || "").replace(/,/g, ""));
    const savings = parseFloat((rec["Member Savings Amount"] || "").replace(/,/g, ""));

    return !(spend === 0 && units === 0 && fees === 0 && savings === 0);
});

// RETURN TO LOOP
let stringifiedRecords = parsedRecords.map(row => JSON.stringify(row));
output.set("ParsedRecords", stringifiedRecords);