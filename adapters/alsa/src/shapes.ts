/** What the tools return, and nothing of the upstream's own shape. */

export interface Stop {
  id: string;
  name: string;
  province: string;
}

export interface Station extends Stop {
  /** The stops of a "all stops" group, such as a city with several bus stations. Empty for a single stop. */
  stops: Stop[];
  /** What the site matches a typed query against, folded: the name and every stop's name. */
  searchText: string;
}

export interface Fare {
  name: string;
  description: string;
  priceEur: number;
}

export interface Journey {
  index: number;
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  originId: string;
  originName: string;
  destinationId: string;
  destinationName: string;
  line: string | null;
  serviceTypes: string[];
  transfers: number;
  durationMinutes: number | null;
  nightBus: boolean;
  wifi: boolean;
  bookable: boolean;
  fares: Fare[];
  cheapestEur: number | null;
}

export interface FarePackage {
  id: string;
  name: string;
  priceEur: number;
  genericPriceEur: number;
  recommended: boolean;
  enabled: boolean;
  /** The short list of what the package includes, as plain text. */
  includes: string[];
  /** The full conditions, as plain text. */
  conditions: string[];
}

export interface Search {
  originId: string;
  destinationId: string;
  /** YYYY-MM-DD. */
  date: string;
  adults: number;
}
