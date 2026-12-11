/** Trimmed from a live capture (2026-12-11): a few stations, no account or session data. */
export const ORIGINS_FIXTURE = [
  {
    "id": "425",
    "name": "Santander",
    "provincecountryName": "Cantabria, España",
    "nameAutocomplete": "Santander",
    "simplifiedName": "Santander"
  },
  {
    "id": "90155",
    "name": "Madrid (Todas las paradas)",
    "provincecountryName": "Madrid, España",
    "nameAutocomplete": "Madrid  Aeropuerto Madrid - Barajas T4 Ctra.A2-Pol.Ind.Las Mercedes Madrid Canillejas Madrid Estacion Sur Madrid Interc. Av America Madrid Interc. Moncloa Madrid Interc. Pl. Eliptica Madrid Puente De La Cea",
    "simplifiedName": "Madrid",
    "stopsList": [
      {
        "id": "5555",
        "name": "Aeropuerto Madrid - Barajas T4",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Aeropuerto Madrid - Barajas T4",
        "simplifiedName": "Madrid"
      },
      {
        "id": "10007",
        "name": "Ctra.A2-Pol.Ind.Las Mercedes",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Ctra.A2-Pol.Ind.Las Mercedes",
        "simplifiedName": "Madrid"
      },
      {
        "id": "6156",
        "name": "Madrid Canillejas",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Madrid Canillejas",
        "simplifiedName": "Madrid"
      }
    ]
  },
  {
    "id": "90365",
    "name": "Bilbao (Todas las paradas)",
    "provincecountryName": "Bizkaia, España",
    "nameAutocomplete": "Bilbao  Bilbao Intermodal",
    "simplifiedName": "Bilbao"
  }
];

export const DESTINATIONS_FIXTURE = [
  {
    "id": "90155",
    "name": "Madrid (Todas las paradas)",
    "provincecountryName": "Madrid, España",
    "nameAutocomplete": "Madrid  Aeropuerto Madrid - Barajas T4 Madrid Interc. Av America Madrid Interc. Moncloa",
    "simplifiedName": "Madrid",
    "stopsList": [
      {
        "id": "5555",
        "name": "Aeropuerto Madrid - Barajas T4",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Aeropuerto Madrid - Barajas T4",
        "simplifiedName": "Madrid"
      },
      {
        "id": "5155",
        "name": "Madrid Interc. Av América",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Madrid Interc. Av America",
        "simplifiedName": "Madrid"
      },
      {
        "id": "5558",
        "name": "Madrid Interc. Moncloa",
        "provincecountryName": "Madrid, España",
        "nameAutocomplete": "Madrid Interc. Moncloa",
        "simplifiedName": "Madrid"
      }
    ]
  },
  {
    "id": "90365",
    "name": "Bilbao (Todas las paradas)",
    "provincecountryName": "Bizkaia, España",
    "nameAutocomplete": "Bilbao  Bilbao Intermodal",
    "simplifiedName": "Bilbao",
    "stopsList": [
      {
        "id": "365",
        "name": "Bilbao Intermodal",
        "provincecountryName": "Bizkaia, España",
        "nameAutocomplete": "Bilbao Intermodal",
        "simplifiedName": "Bilbao"
      }
    ]
  },
  {
    "id": "90596",
    "name": "Zaragoza (Todas las paradas)",
    "provincecountryName": "Zaragoza, España",
    "nameAutocomplete": "Zaragoza  Zaragoza",
    "simplifiedName": "Zaragoza",
    "stopsList": [
      {
        "id": "596",
        "name": "Zaragoza",
        "provincecountryName": "Zaragoza, España",
        "nameAutocomplete": "Zaragoza",
        "simplifiedName": "Zaragoza"
      }
    ]
  },
  {
    "id": "431",
    "name": "Torrelavega",
    "provincecountryName": "Cantabria, España",
    "nameAutocomplete": "Torrelavega",
    "simplifiedName": "Torrelavega"
  }
];

export const JOURNEYS_FIXTURE = {
  "journeys": [
    {
      "index": 0,
      "departureDate": 1797032700000,
      "arrivalDate": 1797052500000,
      "arrivalDataToFilter": "12/12/2026 06:15",
      "departureDataToFilter": "12/12/2026 00:45",
      "arrivalTime": "06:15",
      "departureTime": "00:45",
      "destinationName": "Aeropuerto Madrid - Barajas T4",
      "destinationId": "5555",
      "originName": "Santander",
      "originId": "425",
      "lineName": "Supra",
      "serviceTypeDescList": [
        "Supra"
      ],
      "transfersNumber": 0,
      "takes": 530,
      "canBeSold": "V",
      "warning": "",
      "busCharacteristic": {
        "characteristicList": [
          {
            "code": "1",
            "description": "WIFI"
          },
          {
            "code": "12",
            "description": "Admite bono ministerio"
          },
          {
            "code": "SPORT",
            "description": "Material deportivo"
          }
        ],
        "isNightBus": true
      },
      "fares": [
        {
          "index": 0,
          "price": 47.94,
          "fareType": "BASE",
          "fareName": "SUPER FLEX",
          "fareTypeDescription": "Puedes anular y cambiar"
        }
      ]
    },
    {
      "index": 2,
      "arrivalDataToFilter": "12/12/2026 13:40",
      "departureDataToFilter": "12/12/2026 08:00",
      "arrivalTime": "13:40",
      "departureTime": "08:00",
      "destinationName": "Aeropuerto Madrid - Barajas T4",
      "destinationId": "5555",
      "originName": "Santander",
      "originId": "425",
      "lineName": "",
      "serviceTypeDescList": [
        "Comfort"
      ],
      "transfersNumber": 0,
      "takes": 540,
      "canBeSold": "V",
      "warning": "",
      "busCharacteristic": {
        "characteristicList": [
          {
            "code": "12",
            "description": "Admite bono ministerio"
          },
          {
            "code": "SPORT",
            "description": "Material deportivo"
          },
          {
            "code": "CONTIGUOUSPAX",
            "description": "Bloquea el asiento contiguo"
          }
        ],
        "isNightBus": false
      },
      "fares": [
        {
          "index": 0,
          "price": 40.89,
          "fareType": "BASE",
          "fareName": "SUPER FLEX",
          "fareTypeDescription": "Puedes anular y cambiar"
        }
      ]
    },
    {
      "index": 4,
      "arrivalDataToFilter": "12/12/2026 20:30",
      "departureDataToFilter": "12/12/2026 15:30",
      "arrivalTime": "20:30",
      "departureTime": "15:30",
      "destinationName": "Aeropuerto Madrid - Barajas T4",
      "destinationId": "5555",
      "originName": "Santander",
      "originId": "425",
      "lineName": "Supra",
      "serviceTypeDescList": [
        "Supra"
      ],
      "transfersNumber": 0,
      "takes": 500,
      "canBeSold": "V",
      "warning": "",
      "busCharacteristic": {
        "characteristicList": [
          {
            "code": "1",
            "description": "WIFI"
          },
          {
            "code": "12",
            "description": "Admite bono ministerio"
          },
          {
            "code": "SPORT",
            "description": "Material deportivo"
          }
        ],
        "isNightBus": false
      },
      "fares": [
        {
          "index": 0,
          "price": 47.94,
          "fareType": "BASE",
          "fareName": "SUPER FLEX",
          "fareTypeDescription": "Puedes anular y cambiar"
        }
      ]
    }
  ]
};

export const PACKAGES_FIXTURE = {
  "packageFareList": [
    {
      "farePackageId": "641",
      "packageName": "Superflexible",
      "packageDescription": "AP piloto",
      "genericPackagePrice": 5.0,
      "packagePrice": 4.0,
      "totalPassengerPackagePrice": 4.0,
      "totalPassengerPackageGrossPrice": 5.0,
      "recommended": true,
      "enabled": true,
      "packageObservations": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Cambios gratis hasta 24h antes de la salida</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Selección de asiento gratis</p>"
        }
      ],
      "packageObservationsOther": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\"><strong>Cambios:</strong> Gratis hasta 24h antes de la salida. 90% de reembolso entre 24h y 2h antes de la salida del servicio.<br><strong>Anulaciones:</strong> Reembolso del 100% hasta 48h antes de la salida, reembolso del 90%, entre 48h y 24h y entre 24h y 2h reembolso del 80%.</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Selección de asiento gratis</p>"
        },
        {
          "iconId": "picto_equipaje",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">30kg en total (máx. 2 bultos)</p>"
        }
      ]
    },
    {
      "farePackageId": "626",
      "packageName": "Flexible",
      "packageDescription": "AP piloto",
      "genericPackagePrice": 4.0,
      "packagePrice": 0.0,
      "totalPassengerPackagePrice": 0.0,
      "totalPassengerPackageGrossPrice": 4.0,
      "recommended": false,
      "enabled": true,
      "packageObservations": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Cambios gratis hasta 48h antes de la salida</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">50% dto. Selección de asiento</p>"
        }
      ],
      "packageObservationsOther": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\"><strong>Cambios:</strong> Gratis hasta 48h antes de la salida. 90% de reembolso entre 48h y 24h y 80% de reembolso entre 24h y 2h antes de la salida del servicio.<br><strong>Anulaciones:</strong> Reembolso del 90% entre 7 días y 48h, reembolso del 80% entre 48h y 24h y entre 24h y 2h reembolso del 70%.</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">50% dto. Selección de asiento</p>"
        },
        {
          "iconId": "picto_equipaje",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">25kg en total (máx. 2 bultos)</p>"
        }
      ]
    },
    {
      "farePackageId": "46",
      "packageName": "Básica",
      "packageDescription": "AP piloto",
      "genericPackagePrice": 0.0,
      "packagePrice": 0.0,
      "totalPassengerPackagePrice": 0.0,
      "totalPassengerPackageGrossPrice": 0.0,
      "recommended": false,
      "enabled": false,
      "packageObservations": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Cambios gratis hasta 7 días antes de la salida</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Selección de asiento desde 2,5&euro;</p>"
        }
      ],
      "packageObservationsOther": [
        {
          "iconId": "picto_gestion",
          "description": "<p style=\"margin-bottom:0;text-align:left;\"><strong>Cambios:</strong> Gratis hasta 7 días antes de la salida.90% de reembolso entre 7 días y 48h, 80% de reembolso entre 48h y 24h y 70% de reembolso entre 24h y 2h antes de la salida del servicio.<br><strong>Anulaciones:</strong> Reembolso del 90% hasta 7 días antes de la salida del servicio. Entre 7 días y 48h reembolso del 80%, entre 48h y 24h del 70% y entre 24h y 2h reembolso del 50%.</p>"
        },
        {
          "iconId": "picto_asiento",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">Selección de asiento desde 2,5&euro;</p>"
        },
        {
          "iconId": "picto_equipaje",
          "description": "<p style=\"margin-bottom:0;text-align:left;\">20kg en total (máx. 2 bultos)</p>"
        }
      ]
    }
  ]
};

/** What the home page carries that the connector reads. Synthetic: a real page has session data in it. */
export const HOME_HTML_FIXTURE = `<html><head><script>Liferay.authToken = 'testToken1';</script></head><body></body></html>`;
