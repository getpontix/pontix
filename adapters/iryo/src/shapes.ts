/** What the tools return, and nothing of the upstream's own shape. */

export interface Station {
  /** iryo's station code (UIC), the id every other call takes: `71801`, or `X0000` for "all stations" of a city. */
  id: string;
  name: string;
  city: string;
  shortCode: string;
  /** The ids of the stations a "Todas las estaciones" group stands for. Empty for a single station. */
  children: string[];
  /** What a typed query is matched against, folded: name, city and short code. */
  searchText: string;
}

export interface Fare {
  /** iryo's product family, e.g. `IN01`. */
  family: string;
  name: string;
  priceEur: number;
}

export interface FareType {
  name: string;
  description: string;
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
  /** The train number of each leg. */
  trains: string[];
  transfers: number;
  durationMinutes: number | null;
  bookable: boolean;
  fares: Fare[];
  cheapestEur: number | null;
}

export interface Search {
  originId: string;
  destinationId: string;
  /** YYYY-MM-DD. */
  date: string;
  adults: number;
}

export interface JourneyList {
  journeys: Journey[];
  /** The fares those journeys offer, once each, with what they include. */
  fareTypes: FareType[];
}
