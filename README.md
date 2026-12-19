# LLM-test

## Morning documents for Hermes

Deploy this route before enabling transaction invoices in Hermes. Only the configured Hermes VM may use these endpoints.

`POST /api/receipts/preview` takes a customer name, description, date (YYYY-MM-DD) and language (he or en). Both types use the same VAT settings and ILS amounts.

- Omit `documentType` or use 320 for חשבונית מס/קבלה. Supply 1–50 payments with amount, method and date. The total comes from these payments.
- Set `documentType` to 300 only for an explicit חשבון עסקה request. Supply a positive `amount` with up to two decimal places. Omit `payments`. Include `dueDate` only when requested.

Example preview body

```json
{"customerName":"Test","description":"Consulting","date":"2026-12-18","language":"he","documentType":300,"amount":100,"dueDate":"2027-01-01"}
```

For drafts, verify the returned document type and decode `pdfBase64`. Stop there. For authorized issuance only, send the unchanged preview input as `receipt` with its `confirmation` to `POST /api/receipts/issue` within 15 minutes. Changes require another preview. Check Morning before retrying an uncertain issuance.
