// Stand der bved-REST-APIs, gegen den diese Fassung gebaut und geprüft ist. Jede API
// zählt für sich; die Paketversion folgt deshalb dem Dateistandard (3.10.x).

import { BR_API_VERSION } from './types-result.js';

export const API_VERSIONS = {
  /** billing-unit-data */
  bud: '1.0.3',
  /** on-site-roles */
  osr: '2.0.3',
  /** billing-input */
  bi: '1.1.0',
  /** billing-result */
  br: BR_API_VERSION,
} as const;
