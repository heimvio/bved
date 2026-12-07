# Changelog

## 3.10.0

The version now follows the file standard (bved 3.10); see "Versioning" in the README. Existing exports are unchanged.

- REST APIs: convert between DTM/DTK files and messages of billing-unit-data 1.0.3, on-site-roles 2.0.3 and billing-input 1.1.0 (`operationsFromZip`, `zipFromOperations`, `operationsFromExport`, `exportFromOperations`, `bundleFromOperations`).
- REST APIs: billing results as billing-result 1.0.3 and back (`resultFromOutbound`, `importFromResult`, `resultDocuments`).
- Cost key mapping between table K and the API keys (`apiCostKey`, `fileCostKey`).
- `buildExport` writes DTM and DTK files plus zip from database records.
- New entry `@heimvio/bved/schema` and command `bved-schema`: JSON Schemas, TypeScript types and a validator from the bved OpenAPI files you download yourself.
- Synthetic test data for four scenarios under `@heimvio/bved/fixtures/`.
- New dependencies `ajv`, `ajv-errors`, `ajv-formats` and `yaml`, loaded only by `@heimvio/bved/schema`.
