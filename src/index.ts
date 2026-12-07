// @heimvio/bved — Dateistandard bved 3.10 (ehem. ARGE HeiWaKo) und CSV-Stammdaten.

export type {
  Severity,
  SourceRef,
  Finding,
  RecordType,
  FileKind,
  FieldValue,
  BvedRecord,
  ParsedBvedFile,
  FieldDef,
  CodeTable,
} from './types.js';
export { FIELD_TABLES, RECORD_LENGTHS, FILE_RECORD_TYPES } from './fields.js';
export { TABLES, canonicalCode, codeLabel } from './tables.js';
export {
  STANDARD_VERSION,
  BvedFormatError,
  BvedWriteError,
  parseBvedFile,
  writeBvedFile,
  bvedFileName,
  parseBvedFileName,
  isBvedFileName,
  parseBvedRecord,
  writeBvedRecord,
  versionNumber,
} from './codec.js';
export type {
  MasterDataBundle,
  BundleFile,
  BundleProperty,
  BundleUnit,
  BundleOccupancy,
  BundleFuel,
  BundleCost,
  BundleEnergyMix,
  ShareCategory,
} from './bundle.js';
export { bundleFromBved, mergeBundles, emptyBundle, deriveVatRate } from './bundle.js';
export type { OutboundData, OutboundUser, OutboundLine, OutboundS35a, OutboundDocument } from './outbound.js';
export { buildOutbound } from './outbound.js';
export { zipFiles, unzipFiles } from './zip.js';
export type { TargetField, CsvMapping, CsvPreset } from './csv/presets.js';
export { CSV_PRESETS, TARGET_FIELDS } from './csv/presets.js';
export type { CsvFileInfo } from './csv/index.js';
export { inspectCsv, bundleFromCsv } from './csv/index.js';
export { gnum, gdate } from './csv/parse.js';
export { detectAndDecode, decodeLatin9, encodeLatin9 } from './encoding.js';
export type { TextEncodingName } from './encoding.js';
export { sha256Hex } from './sha256.js';

// Export der Hausverwaltung: DTM und DTK samt Zip
export type { BvedFieldValue, BvedExportRecord, BvedExportData, ExportFile, CostSum, ExportResult } from './export.js';
export { HEIMVIO_PROVIDER_KEY, fileProviderKey, hasErrors, buildExport, fileSlug, exportZipName } from './export.js';

// REST-APIs des bved: Nachrichten, Umwandlung in Dateien und zurück.
// Der Validator liegt unter `@heimvio/bved/schema`, damit dieser Einstieg ohne Ajv auskommt.
export type * from './api/types-input.js';
export type { BvedOperations, OperationsContext } from './api/operations.js';
export { operationsFromExport, exportFromOperations, bundleFromOperations } from './api/operations.js';
export type { OperationsFromFiles } from './api/files.js';
export { operationsFromZip, operationsFromFiles, zipFromOperations } from './api/files.js';
export { apiCostKey, fileCostKey } from './api/cost-keys.js';
export type * from './api/types-result.js';
export type { ResultFromOutboundOptions } from './api/result.js';
export { COST_BLOCK_BY_KEY, COST_KEY_BY_BLOCK, resultFromOutbound } from './api/result.js';
export type {
  ImportSource,
  ImportFile,
  ImportUnitRef,
  ImportLine,
  ImportS35a,
  ImportDocument,
  ExternalBillingImportPayload,
  ResultDocumentRef,
  ImportFromResultOptions,
} from './api/result-import.js';
export { importFromResult, resultDocuments } from './api/result-import.js';
export { API_VERSIONS } from './api/versions.js';
