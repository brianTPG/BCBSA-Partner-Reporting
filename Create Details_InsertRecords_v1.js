// CONFIG
let inputConfig = input.config();
// TABLES
let detailsTable = base.getTable("Quarterly Reporting Detail");
let uploadsTable = base.getTable("Quarterly Uploads");
// CONSTANTS
let row = JSON.parse(inputConfig.rowJSON);
let partnerId = inputConfig.partnerId;
let reportingPeriod = inputConfig.reportingPeriod;
let sourceUploadId = inputConfig.uploadRecordId; // Quarterly Uploads recordId
let reportingYear = inputConfig.ReportingYear?.toString();
let reportingQuarter = inputConfig.ReportingQuarter?.toString();
let submissiondate = inputConfig.SubmittedDate;
let partner_record = inputConfig.PartnerRecord;

// EXTRACT FIELDS FROM ROW
let planId = row["PlanID"];
let contractSpend = parseFloat(row["Contract Spend/Revenue"] || 0);
let units = parseInt(row["Contract Units/Transactions"] || 0);
let adminFees = parseFloat(row["Admin Fee Amount"] || 0);
let memberSavings = parseFloat(row["Member Savings Amount"] || 0);

// SKIP if all financial fields are 0 or null
if (
    contractSpend === 0 &&
    units === 0 &&
    adminFees === 0 &&
    memberSavings === 0
) {
    console.log(`Skipping empty financials for Plan: ${planId}`);
    return;
}

// SEARCH FOR EXISTING RECORD
let existingRecords = await detailsTable.selectRecordsAsync({ recordColorMode: "none" });
let match = existingRecords.records.find(r => {
    let partnerLinks = r.getCellValue("Partner") || [];
    return (
        r.getCellValue("Plan") === planId &&
        partnerLinks.length > 0 &&
        partnerLinks[0].id === partnerId &&
        r.getCellValue("Reporting Period") === reportingPeriod
    );
});

if (match) {
    console.log(`Updating existing record: ${planId}`);
    await detailsTable.updateRecordAsync(match.id, {
        "Contract Spend/Revenue": contractSpend,
        "Contract Units/Transaction Count": units,
        "Admin Fee Amount": adminFees,
        "Member Savings Amount": memberSavings,
        "Source Upload": [{ id: sourceUploadId }],
        "Submitted Date": submissiondate,
        "Last Modified Date": new Date()
    });
} else {
    console.log(`Creating new record: ${planId}`);
    await detailsTable.createRecordAsync({
        "Plan": planId,
        "Partner": [{ id: partner_record[0] }],
        "Reporting Year": { name: reportingYear },
        "Reporting Quarter": { name: reportingQuarter },
        "Contract Spend/Revenue": contractSpend,
        "Contract Units/Transaction Count": units,
        "Admin Fee Amount": adminFees,
        "Member Savings Amount": memberSavings,
        "Source Upload": [{ id: sourceUploadId }],
        "Submitted Date": submissiondate
    });
}