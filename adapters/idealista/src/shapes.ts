/** What the tools return, and nothing of the upstream's own markup. */

export type Operation = "rent" | "sale";

export interface SearchQuery {
  operation: Operation;
  /** Idealista's location slug as its search URLs spell it: `madrid-madrid`, `valencia/benimaclet`. */
  location: string;
  minPrice?: number;
  maxPrice?: number;
  /** Minimum size in square metres. */
  minSize?: number;
  /** 1, 2 or 3 bedrooms exactly; 4 stands for the site's "4 or more". */
  bedrooms?: number;
  /** 1-based result page, 30 listings each. */
  page: number;
}

export interface Listing {
  id: string;
  url: string;
  title: string;
  priceEur: number;
  /** `month` for a rental, null for a sale. */
  pricePeriod: "month" | null;
  /** The price before a reduction, when the site shows one. */
  previousPriceEur?: number;
  sizeM2: number | null;
  rooms: number | null;
  /** The floor as the site words it: `2ª planta`, `Bajo`. */
  floor: string | null;
  /** The rest of what the card says: `exterior`, `con ascensor`, `Garaje incluido`. */
  features: string[];
  /** The short description the listing shows in a result list, cut by the site. */
  description: string | null;
  /** Only when a business advertises it; a private advertiser's name is never returned. */
  agency?: string;
  /** When it was published, as the site words it: `hace 3 horas`, `Publicado ayer`, `08 dic`. */
  published: string | null;
}

export interface ListingPage {
  /** How many listings the search matches in all, as the page's heading says; null when the heading has none. */
  total: number | null;
  page: number;
  hasNextPage: boolean;
  listings: Listing[];
  /** Cards on the page the connector could not read (a price on request, or markup it does not know), left out of `listings`. */
  skipped: number;
}

export interface FeatureGroup {
  title: string;
  items: string[];
}

export interface ListingDetail {
  id: string;
  url: string;
  title: string;
  /** Rent or sale, read from the title. */
  operation: Operation | null;
  /** `piso`, `casa`, `estudio`... as the site names it. */
  propertyType: string | null;
  /** The zone and city the site shows, approximate by design: `Sol, Madrid`. */
  location: string | null;
  priceEur: number;
  pricePeriod: "month" | null;
  pricePerM2Eur: number | null;
  /** Built size. */
  sizeM2: number | null;
  usableM2: number | null;
  rooms: number | null;
  bathrooms: number | null;
  floor: string | null;
  /** The site's feature lists, grouped as it groups them. */
  featureGroups: FeatureGroup[];
  description: string | null;
  /** Only when a business advertises it. */
  agency?: string;
  /** `Anuncio actualizado ...` as the site words it, when it shows one. */
  updatedAt?: string;
}
