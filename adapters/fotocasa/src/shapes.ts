/** What the tools return, and nothing of the upstream's own JSON. */

export type Operation = "rent" | "sale";

export interface SearchQuery {
  operation: Operation;
  /** The municipality segment of the site's URLs: `madrid-capital`, `valencia-capital`, `madrid-provincia`. */
  location: string;
  /** The zone segment after it: `todas-las-zonas` for the whole place, or a district such as `chamberi`. */
  zone: string;
  minPrice?: number;
  maxPrice?: number;
  /** Minimum size in square metres. */
  minSize?: number;
  /** Minimum number of bedrooms: the site counts "2 or more", not "exactly 2". */
  minRooms?: number;
  /** 1-based result page, 30 listings each. */
  page: number;
}

export interface Listing {
  id: string;
  url: string;
  /** The site's own type and subtype, in English as its data words them: `Flat` / `Study`, `Flat` / `Attic`, `House` / `Chalet`. */
  propertyType: string;
  propertySubtype: string | null;
  priceEur: number;
  /** `month` for a rental, null for a sale. */
  pricePeriod: "month" | null;
  sizeM2: number | null;
  rooms: number | null;
  bathrooms: number | null;
  /** The place the card gives, street first when the site shows one: `Diego de León, Castellana`. */
  location: string | null;
  district: string | null;
  neighborhood: string | null;
  municipality: string | null;
  zipCode: string | null;
  /** Approximate by design: the site does not show an exact position for most listings. */
  latitude: number | null;
  longitude: number | null;
  /** The amenities the card flags, by the site's own key: `elevator`, `furnished`, `air_conditioner`, `terrace`. */
  features: string[];
  /** True for a seasonal rental (months, not a long lease). */
  temporary: boolean;
  /** The short description the card shows, cut by the site; phones and emails replaced. */
  description: string | null;
  /** The date the listing was created, `YYYY-MM-DD`. */
  published: string | null;
  /** Only when a business advertises it; a private advertiser's name is never returned. */
  agency?: string;
}

export interface ListingPage {
  /** How many listings the search matches in all. */
  total: number;
  page: number;
  hasNextPage: boolean;
  listings: Listing[];
  /** Listings on the page the connector could not read (no price, or a shape it does not know), left out of `listings`. */
  skipped: number;
}

export interface ListingDetail {
  id: string;
  /** The listing's page; null only when the page gives neither its own link nor whether it is a rent or a sale. */
  url: string | null;
  title: string;
  operation: Operation | null;
  propertyType: string | null;
  propertySubtype: string | null;
  /** The place as the page gives it, from the street down to the province. Approximate: the site hides the exact spot. */
  street: string | null;
  neighborhood: string | null;
  district: string | null;
  municipality: string | null;
  province: string | null;
  zipCode: string | null;
  latitude: number | null;
  longitude: number | null;
  priceEur: number;
  pricePeriod: "month" | null;
  sizeM2: number | null;
  rooms: number | null;
  bathrooms: number | null;
  /** The floor as the site words it: `Bajos`, `Entresuelo`, `3ª planta`. */
  floor: string | null;
  /** Age band as the site words it: `50 a 70 años`. */
  antiquity: string | null;
  conservation: string | null;
  orientation: string | null;
  elevator: boolean | null;
  furnished: boolean | null;
  temporary: boolean;
  /** The amenities the page lists, as the site words them: `Aire acondicionado`, `Cocina Equipada`. */
  extras: string[];
  /** The whole description; phones and emails replaced. */
  description: string | null;
  /** The date the listing was created, `YYYY-MM-DD`. */
  published: string | null;
  /** Only when a business advertises it. */
  agency?: string;
}
