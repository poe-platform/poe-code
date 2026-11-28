Minimal XLSX merge fixtures: `cover.xlsx` contains `Cover!A1 = April`;
`contract.xlsx` contains `Invoices!A1 = 40`, the workbook name
`ContractAmount = Invoices!$A$1`, and `Report!B1 = ContractAmount*2`
with a cached value of 80. Gnumeric 1.12.56 preserves the name and value
when merging and recalculating these workbooks.
