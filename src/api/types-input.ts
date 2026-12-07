// REST-JSON des Hinwegs (Hausverwaltung → Messdienst), von Hand geschrieben:
// billing-unit-data 1.0.3 (BUD), on-site-roles 2.0.3 (OSR), billing-input 1.1.0 (BI).
// Nur die Nachrichten, die die Verwaltung sendet. Feldnamen und Werte wie in der
// Schnittstelle; Längen und Wertebereiche prüft das Schema, nicht der Typ.
// Datumsangaben sind ISO yyyy-mm-dd, Beträge und Mengen Zahlen.

export interface InputAddress {
  street?: string;
  postalcode?: string;
  city?: string;
  /** ISO 3166-1 alpha-3 */
  country?: string;
}

// --- BUD: sendSetup ----------------------------------------------------------

export interface SetupRequest {
  /** Liegenschaftsnummer des Messdienstes, 9 Stellen. */
  billingunitMscnumber: string;
  /** Objektnummer der Verwaltung (L Feld 12). */
  billingunitPmnumber?: string;
  /** Kundennummer der Verwaltung beim Messdienst. */
  customerMscnumber: string;
  description?: string;
  residentialunits: SetupResidentialUnit[];
}

export interface SetupResidentialUnit {
  /** Wohnungsnummer des Messdienstes, 4 Stellen. */
  residentialunitMscnumber?: string;
  /** Kennung der Wohnung bei der Verwaltung; bleibt beim Nutzerwechsel gleich. */
  residentialunitPmnumber?: string;
  address?: InputAddress;
  positiontext?: string;
  validfrom?: string;
  floornumber?: number;
  floortype?: 'UPPER_FLOOR' | 'GROUND_FLOOR' | 'BASEMENT' | 'ATTIC' | 'MEZZANINE' | 'CELLAR';
  positiondetail?: string;
  entrancenumber?: string;
  doornumber?: string;
  description?: string;
  heatedfloorspace?: number;
  totalfloorspace?: number;
  heatedenclosedspace?: number;
  totalenclosedspace?: number;
  /** Nur Hilfe beim Zuordnen; verbindlich ist OSR. */
  currentbillingrecipient?: {
    partnerPmnumber?: string;
    name?: string;
    firstname?: string;
    additionalname?: string;
  };
}

// --- OSR: sendOnSiteRoles ------------------------------------------------------

/** Vollständiger Stand einer Wohnung. */
export interface SendOnSiteRoles {
  billingunitMscnumber: string;
  billingunitPmnumber?: string;
  residentialunitMscnumber: string;
  residentialunitPmnumber?: string;
  partners: OnSitePartner[];
  billingcontracts?: BillingContract[];
  terminateallbillingcontracts?: boolean;
  terminateallbillingcontractsat?: string;
  consumptioninformationcontracts?: ConsumptionInformationContract[];
  terminateallconsumptioninformationcontracts?: boolean;
  terminateallconsumptioninformationcontractsat?: string;
}

export interface OnSitePartner {
  /** Kennung bei der Verwaltung, innerhalb einer Nachricht eindeutig. */
  partnerPmnumber: string;
  name: string;
  firstname?: string;
  additionalname?: string;
  commercial: 'COMMERCIAL' | 'NON_COMMERCIAL' | 'UNKNOWN';
  email?: string;
  phonenumbers?: { number: string; type: 'MOBILE' | 'LANDLINE' | 'PRIVATE' | 'BUSINESS' | 'OTHER' }[];
  /** Fehlt sie, gilt die Anschrift der Wohnung. */
  alternativeaddress?: InputAddress;
  taxnumber?: string;
  bankaccount?: { iban: string };
}

export interface ContractRecipient {
  owner: boolean;
  partnerPmnumber: string;
}

export interface BillingContract {
  validfrom: string;
  /** fehlt = läuft weiter */
  validto?: string;
  vacancy: boolean;
  billingrecipient: ContractRecipient;
  additionalbillingrecipient?: ContractRecipient;
  /** Leistungsgeber */
  sender?: { partnerPmnumber: string };
}

export interface ConsumptionInformationContract {
  validfrom: string;
  validto?: string;
  partnerPmnumber: string;
}

// --- BI: sendBillingInput ------------------------------------------------------

export interface BillingInput {
  currency: string;
  expectedvat: 'GROSS' | 'NET' | 'VAT';
  energysources?: EnergySource[];
  co2configuration?: Co2Configuration;
  heatingsysteminvoices?: HeatingSystemInvoice[];
  ancillaryinvoices?: AncillaryInvoice[];
  billingrecipients?: BillingRecipientInput[];
  /** Vorhanden = Umlageausfallwagnis ist aktiv. */
  riskallocationdefaultpercentage?: number;
}

export interface InputAmount {
  grossamount?: number;
  vatamount?: number;
  netamount?: number;
  vatrate?: number;
  text?: string;
}

export interface InputCost {
  /** Kostenschlüssel der API, z. B. 6.0.1 */
  key: string;
  accountinggroup?: number;
  text?: string;
}

export type EnergySourceType =
  | 'LIGHT_FUEL_OIL'
  | 'HEAVY_FUEL_OIL'
  | 'COKE'
  | 'WOOD_PELLETS'
  | 'LIGHT_NATURAL_GAS'
  | 'HEAVY_NATURAL_GAS'
  | 'BIO_GAS'
  | 'LOCAL_HEAT'
  | 'DISTRICT_HEATING'
  | 'LIQUID_GAS'
  | 'ELECTRICITY'
  | 'WOOD'
  | 'WOOD_AIRDRY'
  | 'WOOD_CHIPS'
  | 'GEOTHERMAL'
  | 'LIGNITE'
  | 'HARD_COAL'
  | 'BROWN_COAL'
  | 'ELECTRICITY_FOR_HEAT_PUMP'
  | 'SOLAR_ENERGY'
  | 'NUCLEAR_ENERGY'
  | 'RENEWABLE'
  | 'OTHER';

export interface EnergySource {
  begin?: string;
  end?: string;
  energysourcetype: EnergySourceType;
  /** Heizwert in kWh je Einheit */
  caloricvalue?: number;
  /** Jahresarbeitszahl der Wärmepumpe bzw. Nutzungsfaktor */
  performancefactor?: number;
  totalheatoutput?: number;
  primaryenergyfactor?: number;
  energysourceinvoices?: EnergySourceInvoice[];
  stock?: EnergySourceStock[];
}

export interface EnergySourceInvoice {
  cost: InputCost;
  quantity: number;
  invoicedate?: string;
  amounts: InputAmount;
  unit: string;
  co2emission?: Co2Emission;
}

export interface EnergySourceStock {
  cost: InputCost;
  type: 'INITIAL' | 'REMAINING';
  date?: string;
  amounts?: InputAmount;
  unit: string;
  /** Der Restbestand steht in der Praxis oft negativ. */
  quantity: number;
  co2emission?: Co2Emission;
}

export interface Co2Emission {
  /** kg/kWh */
  factor?: number;
  /** kg */
  quantity: number;
  cost: InputAmount;
  energymix?: {
    energysourcetype: EnergySourceType;
    /** ganze Prozent, 1–100 */
    share: number;
    /** kg/kWh */
    emissionfactor: number;
  }[];
}

export interface Co2Configuration {
  condominium?: boolean;
  totalfloorspace?: number;
  nonresidential?: boolean;
  energyimprovementnotpossible?: boolean;
  heatandhotwaterimprovementnotpossible?: boolean;
  co2sharelandlord?: number;
  districtheatingconnection?: string;
}

export interface WageCosts {
  wagetype: 'PAR35A_ABS1' | 'PAR35A_ABS2' | 'PAR35A_ABS3';
  amounts: InputAmount;
}

export interface HeatingSystemInvoice {
  cost: InputCost;
  invoicedate?: string;
  amounts: InputAmount;
  wagecosts?: WageCosts;
}

export interface AncillaryInvoice extends HeatingSystemInvoice {
  /** Verteilschlüssel Vnn.nn[.nn] */
  allocationkey: string;
}

export interface RecipientAllocation {
  key: string;
  value: number;
  description?: string;
  validfrom?: string;
  validto?: string;
}

export type BudgetPaymentType = 'OVERALL' | 'HEATING_AND_HOT_WATER' | 'HEATING' | 'HOT_WATER' | 'ANCILLARY';

/** Angaben zur Abrechnung je Nutzer; der Nutzer selbst kommt aus OSR. */
export interface BillingRecipientInput {
  residentialunitMscnumber: string;
  residentialunitPmnumber?: string;
  partnerPmnumber: string;
  validfrom: string;
  validto?: string;
  allocations?: RecipientAllocation[];
  riskallocation?: boolean;
  vatdisplay?: 'NO_VAT_DISPLAY' | 'COMMERCIAL_RENTAL' | 'COMMERCIAL_OWNER' | 'ON_BALANCE';
  allocatebillingrecipientchangefee?: boolean;
  exceptedcosts?: { cost: InputCost }[];
  directinvoices?: (HeatingSystemInvoice & { text?: string })[];
  budgetpayments?: { type: BudgetPaymentType; amounts: InputAmount }[];
}
