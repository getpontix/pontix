/** What the tools return, and nothing of the upstream's own shape. */

export interface Station {
  /** Trainline's location id, `urn:trainline:generic:loc:6663`: what `trainline_search_journeys` takes (its numeric part works too). */
  id: string;
  name: string;
  /** A `city` stands for all its stations (Madrid); a `station` is one of them. */
  type: string;
  country?: string;
}

export interface Fare {
  /** What Trainline calls the fare: `Básico`, `Elige`, `OUIGO Plus`. */
  name: string;
  priceEur: number;
  /** Trainline says only a few seats are left at this fare. */
  limited: boolean;
}

export interface FareType {
  name: string;
  /** What the fare includes and its change and refund rules, in Spanish, as Trainline words them. */
  description: string;
}

export interface Journey {
  index: number;
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  originName: string;
  destinationName: string;
  /** The carrier of each leg, `iryo` for what Trainline's data calls ILSA, with no repeats. */
  carriers: string[];
  /** One entry per leg: the service name and number, `AVE 03063`, `iryo 06061`. */
  trains: string[];
  changes: number;
  durationMinutes: number | null;
  bookable: boolean;
  /** Cheapest first. */
  fares: Fare[];
  cheapestEur: number | null;
}

export interface Search {
  /** A Trainline location urn. */
  originId: string;
  destinationId: string;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM, the earliest departure asked for. */
  time: string;
  adults: number;
}

export interface JourneyList {
  journeys: Journey[];
  /** The fares those journeys offer, once each, with what they include. */
  fareTypes: FareType[];
}
