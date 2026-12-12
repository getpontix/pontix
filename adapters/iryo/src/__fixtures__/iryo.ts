/**
 * Trimmed copies of what iryo's API answered on 2026-12-11 (anonymous, no personal
 * data): the station list as is, and a Madrid (all stations) to Barcelona-Sants
 * search on 2026-12-29 cut to three of its fourteen journeys, with the fields
 * this connector does not read dropped. Session tokens are not kept.
 */

export const STATIONS_FIXTURE: unknown = {
  "data": [
    {
      "name": "Barcelona-Sants",
      "shortCode": "BCN",
      "iataCode": "YJB",
      "city": "Barcelona",
      "uicStationCode": "71801",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": 2.1394773,
        "latitude": 41.379335,
        "zoomLevel": 16
      },
      "connectedStations": [
        "04040",
        "60000",
        "04104"
      ]
    },
    {
      "name": "Madrid-Todas las estaciones",
      "shortCode": "MAD",
      "city": "Madrid",
      "uicStationCode": "X0000",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "childStations": [
        "60000",
        "17000"
      ],
      "geoCoordinates": {
        "longitude": -3.70494,
        "latitude": 40.42068,
        "zoomLevel": 8
      },
      "connectedStations": [
        "03208",
        "03216",
        "04040",
        "50500",
        "51003",
        "60911",
        "71801",
        "60600",
        "02003",
        "04104"
      ]
    },
    {
      "name": "Madrid-Atocha",
      "shortCode": "ATC",
      "iataCode": "XOC",
      "city": "Madrid",
      "uicStationCode": "60000",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -3.70494,
        "latitude": 40.42068,
        "zoomLevel": 16
      },
      "connectedStations": [
        "03208",
        "03216",
        "04040",
        "50500",
        "51003",
        "60911",
        "71801",
        "02003",
        "04104"
      ]
    },
    {
      "name": "Madrid-Chamartin",
      "shortCode": "CHM",
      "iataCode": "XTI",
      "city": "Madrid",
      "uicStationCode": "17000",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -3.6825451,
        "latitude": 40.4721436,
        "zoomLevel": 16
      },
      "connectedStations": [
        "03208",
        "03216",
        "60600",
        "60911"
      ]
    },
    {
      "name": "Valencia-Joaquín Sorolla",
      "shortCode": "VLC",
      "iataCode": "YJV",
      "city": "Valencia",
      "uicStationCode": "03216",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -0.3817,
        "latitude": 39.4602,
        "zoomLevel": 16
      },
      "connectedStations": [
        "03208",
        "17000"
      ]
    },
    {
      "name": "Zaragoza-Delicias",
      "shortCode": "ZAZ",
      "iataCode": "XZZ",
      "city": "Zaragoza",
      "uicStationCode": "04040",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -0.9112,
        "latitude": 41.658661,
        "zoomLevel": 16
      },
      "connectedStations": [
        "60000",
        "71801",
        "04104"
      ]
    },
    {
      "name": "Sevilla-Santa Justa",
      "shortCode": "SEV",
      "iataCode": "XQA",
      "city": "Sevilla",
      "uicStationCode": "51003",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -5.974809,
        "latitude": 37.39247,
        "zoomLevel": 16
      },
      "connectedStations": [
        "50500",
        "60000"
      ]
    },
    {
      "name": "Alicante-Terminal",
      "shortCode": "ALC",
      "iataCode": "YJE",
      "city": "Alicante",
      "uicStationCode": "60911",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -0.494972,
        "latitude": 38.344444,
        "zoomLevel": 16
      },
      "connectedStations": [
        "03208",
        "17000",
        "60600"
      ]
    },
    {
      "name": "Córdoba",
      "shortCode": "COR",
      "iataCode": "XOJ",
      "city": "Córdoba",
      "uicStationCode": "50500",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -4.78948,
        "latitude": 37.8884,
        "zoomLevel": 16
      },
      "connectedStations": [
        "51003",
        "54413",
        "60000",
        "02003"
      ]
    },
    {
      "name": "Málaga-María Zambrano",
      "shortCode": "MLG",
      "iataCode": "YJM",
      "city": "Málaga",
      "uicStationCode": "54413",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -4.431944,
        "latitude": 36.711667,
        "zoomLevel": 16
      },
      "connectedStations": [
        "50500",
        "60000",
        "60600",
        "02003"
      ]
    },
    {
      "name": "Cuenca-Fernando Zóbel",
      "shortCode": "CUE",
      "iataCode": "CEJ",
      "city": "Cuenca",
      "uicStationCode": "03208",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -2.146088,
        "latitude": 40.035466,
        "zoomLevel": 15
      },
      "connectedStations": [
        "03216",
        "60911",
        "17000",
        "60600"
      ]
    },
    {
      "name": "Antequera-Santa Ana",
      "shortCode": "ANQ",
      "city": "Antequera",
      "uicStationCode": "02003",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -4.71933,
        "latitude": 37.07043,
        "zoomLevel": 10
      },
      "connectedStations": [
        "50500",
        "54413",
        "60000"
      ]
    },
    {
      "name": "Albacete-Los Llanos",
      "shortCode": "ABC",
      "iataCode": "EEM",
      "city": "Albacete",
      "uicStationCode": "60600",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -1.84836,
        "latitude": 38.9997,
        "zoomLevel": 13
      },
      "connectedStations": [
        "60911",
        "03208",
        "17000"
      ]
    },
    {
      "name": "Tarragona-Camp de Tarragona",
      "shortCode": "TAR",
      "iataCode": "QGN",
      "city": "Tarragona",
      "uicStationCode": "04104",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": 1.274167,
        "latitude": 41.192222,
        "zoomLevel": 16
      },
      "connectedStations": [
        "71801",
        "04040",
        "60000"
      ]
    },
    {
      "name": "Ciudad Real",
      "shortCode": "CDR",
      "iataCode": "CQM",
      "city": "Ciudad Real",
      "uicStationCode": "37200",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -3.9132,
        "latitude": 38.98485,
        "zoomLevel": 16
      },
      "connectedStations": [
        "71801",
        "51003",
        "54413",
        "50500",
        "60000",
        "04040",
        "04104",
        "37700"
      ]
    },
    {
      "name": "Puertollano",
      "shortCode": "PRT",
      "iataCode": "UER",
      "city": "Puertollano",
      "uicStationCode": "37700",
      "uicCountryCode": "71",
      "timezone": "Europe/Madrid",
      "geoCoordinates": {
        "longitude": -4.11167,
        "latitude": 38.69139,
        "zoomLevel": 16
      },
      "connectedStations": [
        "71801",
        "51003",
        "54413",
        "50500",
        "60000",
        "04040",
        "04104",
        "37200"
      ]
    }
  ],
  "total": 16,
  "page": 0,
  "pageSize": 20,
  "sort": []
};

export const SALES_CHANNEL_FIXTURE: unknown = { cfgToken: "test-cfg-token", currency: "EUR" };

/** The page's own config file, where the public API key lives; the key here is made up. */
export const CONFIG_FIXTURE: unknown = { env: "pro", apis: { gateway: { url: "https://api.iryo.eu", apiManager: "test-api-key-123" } } };
export const API_KEY = "test-api-key-123";

export const SEARCH_FIXTURE: unknown = {
  "data": {
    "offer": {
      "travels": [
        {
          "id": "travel_1",
          "direction": "outbound",
          "departure_date": "2026-12-29T00:00:00+0100",
          "origin_station": {
            "timezone": "Europe/Madrid",
            "_u_i_c_station_code": "X0000"
          },
          "destination_station": {
            "timezone": "Europe/Madrid",
            "_u_i_c_station_code": "71801"
          },
          "routes": [
            {
              "transfers": [],
              "bundle_availability": {
                "logical_availability": true,
                "availability": true
              },
              "id": "route",
              "travel_duration": "PT3H16M",
              "legs": [
                {
                  "service_name": "06061",
                  "arrival_station": {
                    "timezone": "Europe/Madrid",
                    "arrival_timestamp": "2026-12-29T09:25:00+0100",
                    "_u_i_c_station_code": "71801"
                  },
                  "service_type": {
                    "code": "IRYO"
                  },
                  "departure_station": {
                    "timezone": "Europe/Madrid",
                    "_u_i_c_station_code": "60000",
                    "departure_timestamp": "2026-12-29T06:09:00+0100"
                  },
                  "id": "0:RDA|06061|IRYO|2026-12-29|2026-12-29T06:09|2026-12-29T09:25;60000;71801",
                  "service_identifier": "0:RDA|06061|IRYO|2026-12-29|2026-12-29T06:09|2026-12-29T09:25",
                  "service_schedule_date": "2026-12-29T00:00:00+0100"
                }
              ],
              "bundles": [
                {
                  "original_price": 47.01,
                  "product_family_id": "IN01",
                  "price": 47.01,
                  "currency": "EUR",
                  "seq": 1,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX036",
                          "original_price": 47.01,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXSG2G",
                          "product_code": "PS_FLEX2",
                          "inventory_class": "IN",
                          "price": 47.01
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PS_FLEX2",
                      "texts_idx": 0
                    }
                  ]
                },
                {
                  "original_price": 39.01,
                  "product_family_id": "IN02",
                  "price": 39.01,
                  "currency": "EUR",
                  "seq": 2,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX036",
                          "original_price": 39.01,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXIN2G",
                          "product_code": "PT_FLEX2",
                          "inventory_class": "IN",
                          "price": 39.01
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PT_FLEX2",
                      "texts_idx": 1
                    }
                  ]
                },
                {
                  "original_price": 77.53,
                  "product_family_id": "IF01",
                  "price": 77.53,
                  "currency": "EUR",
                  "seq": 3,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IF",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BIXXX076",
                          "original_price": 77.53,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXGR2G",
                          "product_code": "PI_GRFLEX2",
                          "inventory_class": "IF",
                          "price": 77.53
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PI_GRFLEX2",
                      "texts_idx": 2
                    }
                  ]
                },
                {
                  "original_price": 58.12,
                  "product_family_id": "IF02",
                  "price": 58.12,
                  "currency": "EUR",
                  "seq": 4,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IF",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BSXXX054",
                          "original_price": 58.12,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXWC2G",
                          "product_code": "PS_CFFLEX2",
                          "inventory_class": "WC",
                          "price": 58.12
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PS_CFFLEX2",
                      "texts_idx": 3
                    }
                  ]
                },
                {
                  "original_price": 39.01,
                  "product_family_id": "IQ01",
                  "price": 39.01,
                  "currency": "EUR",
                  "seq": 5,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX036",
                          "original_price": 39.01,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXIQ2G",
                          "product_code": "PQ_FLEX2",
                          "inventory_class": "QI",
                          "price": 39.01
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PQ_FLEX2",
                      "texts_idx": 4
                    }
                  ]
                }
              ]
            },
            {
              "transfers": [],
              "bundle_availability": {
                "logical_availability": true,
                "availability": true
              },
              "id": "route",
              "travel_duration": "PT3H17M",
              "legs": [
                {
                  "service_name": "06111",
                  "arrival_station": {
                    "timezone": "Europe/Madrid",
                    "arrival_timestamp": "2026-12-29T14:39:00+0100",
                    "_u_i_c_station_code": "71801"
                  },
                  "service_type": {
                    "code": "IRYO"
                  },
                  "departure_station": {
                    "timezone": "Europe/Madrid",
                    "_u_i_c_station_code": "60000",
                    "departure_timestamp": "2026-12-29T11:22:00+0100"
                  },
                  "id": "0:RDA|06111|IRYO|2026-12-29|2026-12-29T11:22|2026-12-29T14:39;60000;71801",
                  "service_identifier": "0:RDA|06111|IRYO|2026-12-29|2026-12-29T11:22|2026-12-29T14:39",
                  "service_schedule_date": "2026-12-29T00:00:00+0100"
                }
              ],
              "bundles": [
                {
                  "original_price": 55.85,
                  "product_family_id": "IN01",
                  "price": 55.85,
                  "currency": "EUR",
                  "seq": 31,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX044",
                          "original_price": 55.85,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXSG2G",
                          "product_code": "PS_FLEX2",
                          "inventory_class": "IN",
                          "price": 55.85
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PS_FLEX2",
                      "texts_idx": 0
                    }
                  ]
                },
                {
                  "original_price": 47.85,
                  "product_family_id": "IN02",
                  "price": 47.85,
                  "currency": "EUR",
                  "seq": 32,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX044",
                          "original_price": 47.85,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXIN2G",
                          "product_code": "PT_FLEX2",
                          "inventory_class": "IN",
                          "price": 47.85
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PT_FLEX2",
                      "texts_idx": 1
                    }
                  ]
                }
              ]
            },
            {
              "transfers": [],
              "bundle_availability": {
                "logical_availability": true,
                "availability": true
              },
              "id": "route",
              "travel_duration": "PT3H22M",
              "legs": [
                {
                  "service_name": "06017",
                  "arrival_station": {
                    "timezone": "Europe/Madrid",
                    "arrival_timestamp": "2026-12-29T22:51:00+0100",
                    "_u_i_c_station_code": "71801"
                  },
                  "service_type": {
                    "code": "IRYO"
                  },
                  "departure_station": {
                    "timezone": "Europe/Madrid",
                    "_u_i_c_station_code": "60000",
                    "departure_timestamp": "2026-12-29T19:29:00+0100"
                  },
                  "id": "0:RDA|06017|IRYO|2026-12-29|2026-12-29T19:29|2026-12-29T22:51;60000;71801",
                  "service_identifier": "0:RDA|06017|IRYO|2026-12-29|2026-12-29T19:29|2026-12-29T22:51",
                  "service_schedule_date": "2026-12-29T00:00:00+0100"
                }
              ],
              "bundles": [
                {
                  "original_price": 66.98,
                  "product_family_id": "IF02",
                  "price": 66.98,
                  "currency": "EUR",
                  "seq": 61,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IF",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BSXXX044",
                          "original_price": 66.98,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXWC2G",
                          "product_code": "PS_CFFLEX2",
                          "inventory_class": "WC",
                          "price": 66.98
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PS_CFFLEX2",
                      "texts_idx": 3
                    }
                  ]
                },
                {
                  "original_price": 55.34,
                  "product_family_id": "IN01",
                  "price": 55.34,
                  "currency": "EUR",
                  "seq": 62,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX032",
                          "original_price": 55.34,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXSG2G",
                          "product_code": "PS_FLEX2",
                          "inventory_class": "IN",
                          "price": 55.34
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PS_FLEX2",
                      "texts_idx": 0
                    }
                  ]
                },
                {
                  "original_price": 86.3,
                  "product_family_id": "IF01",
                  "price": 86.3,
                  "currency": "EUR",
                  "seq": 63,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IF",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BIXXX064",
                          "original_price": 86.3,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXGR2G",
                          "product_code": "PI_GRFLEX2",
                          "inventory_class": "IF",
                          "price": 86.3
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PI_GRFLEX2",
                      "texts_idx": 2
                    }
                  ]
                },
                {
                  "original_price": 47.34,
                  "product_family_id": "IN02",
                  "price": 47.34,
                  "currency": "EUR",
                  "seq": 64,
                  "items": [
                    {
                      "product_type": "ST",
                      "comfort_zone_code": "IN",
                      "passenger_fares": [
                        {
                          "pax_idx": 0,
                          "bucket_code": "BEXXX032",
                          "original_price": 47.34,
                          "passenger_id": "passenger_1",
                          "tariff_code": "DPTXIN2G",
                          "product_code": "PT_FLEX2",
                          "inventory_class": "IN",
                          "price": 47.34
                        }
                      ],
                      "leg_idx": [
                        0
                      ],
                      "product_code": "PT_FLEX2",
                      "texts_idx": 1
                    }
                  ]
                }
              ]
            }
          ]
        }
      ],
      "passengers": [
        {
          "disability_type": "NH",
          "travel_passes": [],
          "discount_cards": [],
          "id": "passenger_1",
          "type": "AD"
        }
      ],
      "commercial_proposals": {
        "outbound": [],
        "inbound": [],
        "names": [
          {
            "products": [
              "PT_FLEX2"
            ],
            "name": "Inicial",
            "description": "The Inicial fare is the most economical of the iryo fares without compromising on comfort. The ticket includes a carry-on bag and a cabin bag so you can travel with everything you need.You can also enjoy our gastronomic offering in the HAIZEA café or in our Mobile Bar. There is also a wide selection of premium drinks, snacks, and coffee served to your seat without having to wait."
          },
          {
            "products": [
              "PS_CFFLEX2"
            ],
            "name": "Infinita",
            "description": "The perfect fare class for business travellers and companies, with the flexibility you need for your business trips and tailored service from our iryo Attendants. You'll travel in maximum comfort in one of our XL leather seats. With our flexible iryo tickets, don't worry if your business meeting changes at the last minute, because you can change the departure time of your trip. Includes a carry-on bag and a cabin bag. In addition, you can also enjoy our gastronomic offering in the HAIZEA cafeteria or our Mobile Bar with a wide selection of premium drinks, snacks, and coffee served straight to your seat with no need to stand in line."
          },
          {
            "products": [
              "PI_GRFLEX2"
            ],
            "name": "Infinita Bistró",
            "description": "The Bistró fare is ideal for business travellers and companies. Select your seat so you can work in complete peace and quiet alongside your colleagues and enjoy maximum comfort in an XL seat, as well as personalized service from our iryo Attendants. With the most flexible conditions of our iryo fares, it offers all the change and cancellation options included in your ticket so that you can adapts your trip to your working needs. It includes a carry-on bag, cabin bag, and a large suitcase. You can also enjoy our HAIZEA gastronomic experience, with a wide variety of menus and D.O. wines, served directly to your seat. If you are looking for flexible iryo tickets, the Bistró fare is the option that best suits your needs at any given time."
          },
          {
            "products": [
              "PS_FLEX2"
            ],
            "name": "Inicial Superior",
            "description": "Within the iryo fare options, the Inicial Superior fare is ideal for those looking to save money on their trips without compromising on flexibility. With excellent conditions, you can adapt your ticket to your needs at any given time, making it the perfect option if you are looking for flexible iryo tickets. It includes a carry-on bag and cabin bag. In addition, you can also enjoy our gastronomic offerings in the HAIZEA café or the Mobile Bar, with a wide selection of premium beverages, snacks, and coffee served directly to your seat."
          }
        ]
      },
      "texts": [
        {
          "sequenceNumber": 1,
          "inventory": "IN",
          "code": "PS_FLEX2",
          "name": "Inicial Superior",
          "productType": "ST",
          "description": "Within the iryo fare options, the Inicial Superior fare is ideal for those looking to save money on their trips without compromising on flexibility. With excellent conditions, you can adapt your ticket to your needs at any given time, making it the perfect option if you are looking for flexible iryo tickets. It includes a carry-on bag and cabin bag. In addition, you can also enjoy our gastronomic offerings in the HAIZEA café or the Mobile Bar, with a wide selection of premium beverages, snacks, and coffee served directly to your seat.",
          "features": [
            "FN1",
            "FN2",
            "CANCN2",
            "BAGGAGE1",
            "BAGGAGE2",
            "BAGGAGE3"
          ]
        },
        {
          "sequenceNumber": 1,
          "inventory": "IN",
          "code": "PT_FLEX2",
          "name": "Inicial",
          "productType": "ST",
          "description": "The Inicial fare is the most economical of the iryo fares without compromising on comfort. The ticket includes a carry-on bag and a cabin bag so you can travel with everything you need.You can also enjoy our gastronomic offering in the HAIZEA café or in our Mobile Bar. There is also a wide selection of premium drinks, snacks, and coffee served to your seat without having to wait.",
          "features": [
            "FN3",
            "CANCN3",
            "BAGGAGE1",
            "BAGGAGE2"
          ]
        },
        {
          "sequenceNumber": 1,
          "inventory": "IF",
          "code": "PI_GRFLEX2",
          "name": "Infinita Bistró",
          "productType": "ST",
          "description": "The Bistró fare is ideal for business travellers and companies. Select your seat so you can work in complete peace and quiet alongside your colleagues and enjoy maximum comfort in an XL seat, as well as personalized service from our iryo Attendants. With the most flexible conditions of our iryo fares, it offers all the change and cancellation options included in your ticket so that you can adapts your trip to your working needs. It includes a carry-on bag, cabin bag, and a large suitcase. You can also enjoy our HAIZEA gastronomic experience, with a wide variety of menus and D.O. wines, served directly to your seat. If you are looking for flexible iryo tickets, the Bistró fare is the option that best suits your needs at any given time.",
          "features": [
            "FN1",
            "FN2",
            "CANCN1",
            "SEATN1",
            "BAGGAGE1",
            "BAGGAGE2"
          ]
        },
        {
          "sequenceNumber": 3,
          "inventory": "WC",
          "code": "PS_CFFLEX2",
          "name": "Infinita",
          "productType": "ST",
          "description": "The perfect fare class for business travellers and companies, with the flexibility you need for your business trips and tailored service from our iryo Attendants. You'll travel in maximum comfort in one of our XL leather seats. With our flexible iryo tickets, don't worry if your business meeting changes at the last minute, because you can change the departure time of your trip. Includes a carry-on bag and a cabin bag. In addition, you can also enjoy our gastronomic offering in the HAIZEA cafeteria or our Mobile Bar with a wide selection of premium drinks, snacks, and coffee served straight to your seat with no need to stand in line. ",
          "features": [
            "FN1",
            "FN2",
            "CANCN2",
            "SEATN1",
            "BAGGAGE1",
            "BAGGAGE2",
            "BAGGAGE4"
          ]
        },
        {
          "sequenceNumber": 1,
          "inventory": "QI",
          "code": "PQ_FLEX2",
          "name": "Quiet Coach",
          "productType": "ST",
          "description": "Quiet area on board the train",
          "features": [
            "QUIET1",
            "FN1",
            "FN2",
            "CANCN5",
            "BAGGAGE1",
            "BAGGAGE2",
            "BAGGAGE6"
          ]
        }
      ]
    }
  },
  "messages": []
};
