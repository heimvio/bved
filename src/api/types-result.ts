// REST-JSON der billing-result-API (BR 1.0.3), von Hand geschrieben: die Antwort
// von getAvailableBillingresultsForPeriod und ihre Bausteine. Pflichtfelder der
// Spezifikation sind hier Pflicht; importFromResult liest trotzdem auch
// Antworten, in denen sie fehlen.

/** Version der API, gegen die diese Typen geschrieben sind. */
export const BR_API_VERSION = '1.0.3';

/**
 * Kostenblock. Die Blöcke enthalten einander (siehe COST_BLOCK_PARENT in
 * result.ts) und dürfen deshalb nicht einfach addiert werden.
 */
export type CostBlock =
  | 'OVERALL'
  | 'HEATING'
  | 'HOT_WATER'
  | 'ANCILLARY'
  | 'HEATING_HOT_WATER'
  | 'COLD_WATER'
  | 'WASTE_WATER'
  | 'COLD_WASTE_WATER';

export type ConsumptionService = 'HEATING' | 'HOT_WATER' | 'COLD_WATER' | 'WASTE_WATER';
export type ConsumptionUnit = 'M3' | 'HCU' | 'KWH' | 'MWH' | 'GJ';
export type ReadingType =
  | 'ESTIMATION'
  | 'ESTIMATION_LASTYEAR'
  | 'ESTIMATION_ETC'
  | 'READING'
  | 'READING_MAIN'
  | 'READING_INTERMEDIATE';
export type WageType = 'PAR35A_ABS1' | 'PAR35A_ABS2' | 'PAR35A_ABS3';

/** Betrag; alle Felder optional, eine Währung gibt es in BR nicht. */
export interface ResultAmount {
  grossamount?: number;
  vatamount?: number;
  netamount?: number;
  vatrate?: number;
  text?: string;
}

export interface ResultAmounts {
  amounts?: ResultAmount;
}

export interface ResultBudgetPayment {
  costblock: CostBlock;
  amounts: ResultAmount;
  /** ISO-Datum. */
  validfrom?: string;
  /** Zahlungen je Jahr: 12 = monatlich. */
  period?: number;
}

export interface BillingBalance {
  costblock: CostBlock;
  totalcosts: ResultAmounts;
  budgetpayments?: ResultBudgetPayment;
  /** Umlageausfallwagnis. */
  riskallocation?: ResultAmounts;
  /** Kosten minus Vorauszahlungen; positiv = Nachzahlung. */
  balances: ResultAmounts;
}

export interface BillingRecipient {
  /** Ordnungsbegriff der Verwaltung, 1–20 Zeichen. */
  partnerPmnumber: string;
  name?: string;
  firstname?: string;
}

export interface UsagePeriod {
  from: string;
  to: string;
  calendardays?: number;
  degreedays?: number;
}

export interface ResultConsumption {
  service?: ConsumptionService;
  amount?: number;
  unitofmeasure?: ConsumptionUnit;
  readingtype?: ReadingType;
}

export interface WageShare {
  amount?: number;
  wagetype?: WageType;
  percentage?: number;
}

/** Position nach § 35a EStG; `amounts` ist die Rechnung, nicht der Nutzeranteil. */
export interface ResultCostPosition {
  costkey: string;
  /** 1–25 Zeichen. */
  costtext: string;
  date?: string;
  amounts: ResultAmount;
  totalwageamount: WageShare;
  individualwageamount: WageShare;
}

/** CO2-Kosten je Empfänger (nicht je Kostenblock). */
export interface Co2Costs {
  allocatedcosts: ResultAmounts;
  unallocatedcosts: ResultAmounts;
  tenantshare?: ResultAmounts;
  tenantpercentage?: number;
}

/** Verweis auf ein Dokument; den Inhalt liefert die documents-API unter `id`. */
export interface BillingDocument {
  id: string;
  doctype: string;
  number?: number;
  filename?: string;
}

export interface IndividualBillingResult {
  /** Wohnungsnummer des Messdienstes, 4 Stellen. */
  residentialunitMscnumber: string;
  residentialunitPmnumber?: string;
  billingrecipient: BillingRecipient;
  additionalbillingrecipient?: BillingRecipient;
  usageperiod: UsagePeriod;
  billingbalances: BillingBalance[];
  newbudgetpayments?: ResultBudgetPayment[];
  consumptions?: ResultConsumption[];
  wagecosts?: ResultCostPosition[];
  co2costs?: Co2Costs;
  billingdocuments?: BillingDocument[];
}

export interface TotalBillingResult {
  consumptions?: ResultConsumption[];
  co2costs?: Co2Costs;
  billingdocuments?: BillingDocument[];
}

export interface ResultBillingPeriod {
  from: string;
  to: string;
  /** Zeitpunkt der letzten Änderung (ISO mit Zeitzone); steigt bei Korrektur. */
  updated?: string;
}

/** Antwort von getAvailableBillingresultsForPeriod. */
export interface BillingResultResponse {
  /** Liegenschaftsnummer des Messdienstes, 9 Stellen. */
  billingunitMscnumber: string;
  billingunitPmnumber?: string;
  billingdate: string;
  billingperiod: ResultBillingPeriod;
  individualbillingresults: IndividualBillingResult[];
  totalbillingresult: TotalBillingResult;
}
