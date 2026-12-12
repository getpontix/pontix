/**
 * A trimmed copy of what `POST /api/journey-search/` answered on 2026-12-12 for Madrid to Barcelona on 2026-12-29:
 * four journeys (iryo, Renfe, Ouigo and one with a limited fare), keeping only the fields the connector reads.
 * Every id that could tie it to a session was replaced; the reference data ids (carriers, locations, fare types) are
 * Trainline's own and stay.
 */
export const SEARCH_FIXTURE: unknown = {
  "data": {
    "journeySearch": {
      "id": "search-0001",
      "journeys": {
        "journey-0001": {
          "id": "journey-0001",
          "direction": "outward",
          "sections": [
            "section-0002"
          ],
          "legs": [
            "leg-0003"
          ],
          "departAt": "2026-12-29T06:09:00+01:00",
          "arriveAt": "2026-12-29T09:25:00+01:00",
          "duration": "PT3H16M"
        },
        "journey-0014": {
          "id": "journey-0014",
          "direction": "outward",
          "sections": [
            "section-0015"
          ],
          "legs": [
            "leg-0016"
          ],
          "departAt": "2026-12-29T06:27:00+01:00",
          "arriveAt": "2026-12-29T09:50:00+01:00",
          "duration": "PT3H23M"
        },
        "journey-0025": {
          "id": "journey-0025",
          "direction": "outward",
          "sections": [
            "section-0026"
          ],
          "legs": [
            "leg-0027"
          ],
          "departAt": "2026-12-29T06:40:00+01:00",
          "arriveAt": "2026-12-29T09:45:00+01:00",
          "duration": "PT3H5M"
        },
        "journey-0034": {
          "id": "journey-0034",
          "direction": "outward",
          "sections": [
            "section-0035"
          ],
          "legs": [
            "leg-0036"
          ],
          "departAt": "2026-12-29T09:22:00+01:00",
          "arriveAt": "2026-12-29T12:39:00+01:00",
          "duration": "PT3H17M"
        }
      },
      "legs": {
        "leg-0003": {
          "id": "leg-0003",
          "duration": "PT3H16M",
          "departAt": "2026-12-29T06:09:00+01:00",
          "arriveAt": "2026-12-29T09:25:00+01:00",
          "timetableId": "06061",
          "transportDesignation": "iryo",
          "arrivalLocation": "782a0c6f7aba5bbc9b3a6935870a68226eee22f2",
          "departureLocation": "ec3b5baaffa4614bf820c0a87c315eb8b1c930e0",
          "carrier": "c81ff9f2dba40804380995843bc8216d654fb0aa",
          "transportMode": "41327bdb2dfc08b2ab1d142ac0cf6103dd8d6f91",
          "vehicleAttributes": [
            "highSpeed"
          ]
        },
        "leg-0016": {
          "id": "leg-0016",
          "duration": "PT3H23M",
          "departAt": "2026-12-29T06:27:00+01:00",
          "arriveAt": "2026-12-29T09:50:00+01:00",
          "timetableId": "03063",
          "transportDesignation": "AVE",
          "arrivalLocation": "db618f8779a286cf523950858ac2d40a323f08be",
          "departureLocation": "b3157bfea4ed8dfadaa7d2e42a1a1cfc0db7dfd1",
          "carrier": "93d729f112f237c9ac6493cff8358f32a9a9c119",
          "transportMode": "2d230b7fdc0ce83b4dc23cde44e34bdc372133c9",
          "vehicleAttributes": [
            "highSpeed"
          ]
        },
        "leg-0027": {
          "id": "leg-0027",
          "duration": "PT3H5M",
          "departAt": "2026-12-29T06:40:00+01:00",
          "arriveAt": "2026-12-29T09:45:00+01:00",
          "timetableId": "06461",
          "transportDesignation": "OUIGO España",
          "arrivalLocation": "78b2929ef342ed1b110c95ef007387183964a1a9",
          "departureLocation": "bcf99cd8db086d9276fbd1f779de8518c788a985",
          "carrier": "6e36370c84aa0efc3491b6d1a440ab0c9aabbbb2",
          "transportMode": "939bda392d2c0cde4db3fde0f3fcdf52f9958b5a",
          "vehicleAttributes": [
            "highSpeed"
          ]
        },
        "leg-0036": {
          "id": "leg-0036",
          "duration": "PT3H17M",
          "departAt": "2026-12-29T09:22:00+01:00",
          "arriveAt": "2026-12-29T12:39:00+01:00",
          "timetableId": "06091",
          "transportDesignation": "iryo",
          "arrivalLocation": "782a0c6f7aba5bbc9b3a6935870a68226eee22f2",
          "departureLocation": "ec3b5baaffa4614bf820c0a87c315eb8b1c930e0",
          "carrier": "c81ff9f2dba40804380995843bc8216d654fb0aa",
          "transportMode": "41327bdb2dfc08b2ab1d142ac0cf6103dd8d6f91",
          "vehicleAttributes": [
            "highSpeed"
          ]
        }
      },
      "sections": {
        "section-0002": {
          "id": "section-0002",
          "alternatives": [
            "alternative-0004",
            "alternative-0005",
            "alternative-0006",
            "alternative-0007",
            "alternative-0008"
          ]
        },
        "section-0015": {
          "id": "section-0015",
          "alternatives": [
            "alternative-0017",
            "alternative-0018",
            "alternative-0019",
            "alternative-0020"
          ]
        },
        "section-0026": {
          "id": "section-0026",
          "alternatives": [
            "alternative-0028",
            "alternative-0029",
            "alternative-0030"
          ]
        },
        "section-0035": {
          "id": "section-0035",
          "alternatives": [
            "alternative-0037",
            "alternative-0038",
            "alternative-0039",
            "alternative-0040",
            "alternative-0041"
          ]
        }
      },
      "alternatives": {
        "alternative-0004": {
          "id": "alternative-0004",
          "price": {
            "amount": 35.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 35.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0009"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0005": {
          "id": "alternative-0005",
          "price": {
            "amount": 43.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 43.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0010"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0006": {
          "id": "alternative-0006",
          "price": {
            "amount": 35.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 35.01,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0011"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0007": {
          "id": "alternative-0007",
          "price": {
            "amount": 54.12,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 54.12,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0012"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0008": {
          "id": "alternative-0008",
          "price": {
            "amount": 73.53,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 73.53,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0013"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0017": {
          "id": "alternative-0017",
          "price": {
            "amount": 31.15,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 31.15,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0021"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:nonflexi",
            "name": "nonflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "Renfe"
          }
        },
        "alternative-0018": {
          "id": "alternative-0018",
          "price": {
            "amount": 34.85,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 34.85,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0022"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "Renfe"
          }
        },
        "alternative-0019": {
          "id": "alternative-0019",
          "price": {
            "amount": 72.85,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 72.85,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0023"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "Renfe"
          }
        },
        "alternative-0020": {
          "id": "alternative-0020",
          "price": {
            "amount": 93.05,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 93.05,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0024"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:flexi",
            "name": "flexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "Renfe"
          }
        },
        "alternative-0028": {
          "id": "alternative-0028",
          "price": {
            "amount": 33,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 33,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0031"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:nonflexi",
            "name": "nonflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "OuigoSpainDirect"
          }
        },
        "alternative-0029": {
          "id": "alternative-0029",
          "price": {
            "amount": 41,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 41,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0032"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:nonflexi",
            "name": "nonflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "OuigoSpainDirect"
          }
        },
        "alternative-0030": {
          "id": "alternative-0030",
          "price": {
            "amount": 45,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 45,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0033"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "OuigoSpainDirect"
          }
        },
        "alternative-0037": {
          "id": "alternative-0037",
          "price": {
            "amount": 39.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 39.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0042"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0038": {
          "id": "alternative-0038",
          "price": {
            "amount": 39.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 39.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0043"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0039": {
          "id": "alternative-0039",
          "price": {
            "amount": 47.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 47.86,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0044"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0040": {
          "id": "alternative-0040",
          "price": {
            "amount": 128.44,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 128.44,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0045"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        },
        "alternative-0041": {
          "id": "alternative-0041",
          "price": {
            "amount": 109.93,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fullPrice": {
            "amount": 109.93,
            "currencyCode": "EUR",
            "currencyConversionApplied": false
          },
          "fares": [
            "fare-0046"
          ],
          "isPartial": false,
          "flexibility": {
            "code": "urn:trainline:flex:semiflexi",
            "name": "semiflexi",
            "language": "es"
          },
          "vendorInformation": {
            "name": "ILSA"
          }
        }
      },
      "fares": {
        "fare-0009": {
          "id": "fare-0009",
          "fareLegs": [
            {
              "legId": "leg-0003",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Inicial"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "6b590c45d073865ee628ef6946a52243e7c42b1c",
          "availability": {
            "status": "available"
          }
        },
        "fare-0010": {
          "id": "fare-0010",
          "fareLegs": [
            {
              "legId": "leg-0003",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Inicial Superior"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "2abae3ff617ee510f90a9ced2c72839d1be169de",
          "availability": {
            "status": "available"
          }
        },
        "fare-0011": {
          "id": "fare-0011",
          "fareLegs": [
            {
              "legId": "leg-0003",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Espacio Silencio"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "7182499a56e04c6710cf1f7f9bf0d611c861e6e6",
          "availability": {
            "status": "available"
          }
        },
        "fare-0012": {
          "id": "fare-0012",
          "fareLegs": [
            {
              "legId": "leg-0003",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Infinita"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "8d8f569fbe4422ab3d7f2f98ffade7471dc06d76",
          "availability": {
            "status": "available"
          }
        },
        "fare-0013": {
          "id": "fare-0013",
          "fareLegs": [
            {
              "legId": "leg-0003",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Infinita Bistró"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "c024621d513a99a59e0f7cd05ff85ec535732f4b",
          "availability": {
            "status": "available"
          }
        },
        "fare-0021": {
          "id": "fare-0021",
          "fareLegs": [
            {
              "legId": "leg-0016",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Estándar"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "ef1231e6415f7e51869722b9c2698d1d6217698d",
          "availability": {
            "status": "available"
          }
        },
        "fare-0022": {
          "id": "fare-0022",
          "fareLegs": [
            {
              "legId": "leg-0016",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Estándar"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "f861ccde8f17e68b69254164c157d7953333a95d",
          "availability": {
            "status": "available"
          }
        },
        "fare-0023": {
          "id": "fare-0023",
          "fareLegs": [
            {
              "legId": "leg-0016",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Confort"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "30f781fb2d11c75ab4072c53e7bf49d4e55ca6ab",
          "availability": {
            "status": "available"
          }
        },
        "fare-0024": {
          "id": "fare-0024",
          "fareLegs": [
            {
              "legId": "leg-0016",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Confort"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "4d69c967c223b0420c6bee9077be2d2488ee6f3d",
          "availability": {
            "status": "available"
          }
        },
        "fare-0031": {
          "id": "fare-0031",
          "fareLegs": [
            {
              "legId": "leg-0027",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Esencial"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "b58b71adb2242034df01356fe2c964c53ca7eaba",
          "availability": {
            "status": "available"
          }
        },
        "fare-0032": {
          "id": "fare-0032",
          "fareLegs": [
            {
              "legId": "leg-0027",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "OUIGO Plus"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "1d27e86c72f176af76ad4c438d2bf9a3ba3f47e8",
          "availability": {
            "status": "available"
          }
        },
        "fare-0033": {
          "id": "fare-0033",
          "fareLegs": [
            {
              "legId": "leg-0027",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "OUIGO Max"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "ea824e89588f691edc12041eda46e2ba37d1a4aa",
          "availability": {
            "status": "available"
          }
        },
        "fare-0042": {
          "id": "fare-0042",
          "fareLegs": [
            {
              "legId": "leg-0036",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Inicial"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "6b590c45d073865ee628ef6946a52243e7c42b1c",
          "availability": {
            "status": "available"
          }
        },
        "fare-0043": {
          "id": "fare-0043",
          "fareLegs": [
            {
              "legId": "leg-0036",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Espacio Silencio"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "7182499a56e04c6710cf1f7f9bf0d611c861e6e6",
          "availability": {
            "status": "available"
          }
        },
        "fare-0044": {
          "id": "fare-0044",
          "fareLegs": [
            {
              "legId": "leg-0036",
              "travelClass": {
                "name": "Standard"
              },
              "comfort": {
                "name": "Inicial Superior"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "2abae3ff617ee510f90a9ced2c72839d1be169de",
          "availability": {
            "status": "available"
          }
        },
        "fare-0045": {
          "id": "fare-0045",
          "fareLegs": [
            {
              "legId": "leg-0036",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Infinita Bistró"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "c024621d513a99a59e0f7cd05ff85ec535732f4b",
          "availability": {
            "status": "limited",
            "remaining": 8
          }
        },
        "fare-0046": {
          "id": "fare-0046",
          "fareLegs": [
            {
              "legId": "leg-0036",
              "travelClass": {
                "name": "First"
              },
              "comfort": {
                "name": "Infinita"
              },
              "reservationType": "reserved"
            }
          ],
          "fareType": "8d8f569fbe4422ab3d7f2f98ffade7471dc06d76",
          "availability": {
            "status": "limited",
            "remaining": 7
          }
        }
      }
    },
    "carriers": {
      "c81ff9f2dba40804380995843bc8216d654fb0aa": {
        "id": "c81ff9f2dba40804380995843bc8216d654fb0aa",
        "code": "urn:trainline:ilsa:carrier:ilsa",
        "name": "ILSA"
      },
      "93d729f112f237c9ac6493cff8358f32a9a9c119": {
        "id": "93d729f112f237c9ac6493cff8358f32a9a9c119",
        "code": "urn:trainline:renfe:carrier:renfe",
        "name": "Renfe"
      },
      "6e36370c84aa0efc3491b6d1a440ab0c9aabbbb2": {
        "id": "6e36370c84aa0efc3491b6d1a440ab0c9aabbbb2",
        "code": "urn:trainline:ouigospaindirect:carrier:ouigo_spain",
        "name": "OUIGO"
      }
    },
    "locations": {
      "ec3b5baaffa4614bf820c0a87c315eb8b1c930e0": {
        "id": "ec3b5baaffa4614bf820c0a87c315eb8b1c930e0",
        "code": "urn:trainline:ilsa:loc:60000",
        "locationType": "station",
        "name": "Madrid Atocha",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      },
      "782a0c6f7aba5bbc9b3a6935870a68226eee22f2": {
        "id": "782a0c6f7aba5bbc9b3a6935870a68226eee22f2",
        "code": "urn:trainline:ilsa:loc:71801",
        "locationType": "station",
        "name": "Barcelona Sants",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      },
      "b3157bfea4ed8dfadaa7d2e42a1a1cfc0db7dfd1": {
        "id": "b3157bfea4ed8dfadaa7d2e42a1a1cfc0db7dfd1",
        "code": "urn:trainline:renfe:loc:60000",
        "locationType": "station",
        "name": "Madrid Atocha",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      },
      "db618f8779a286cf523950858ac2d40a323f08be": {
        "id": "db618f8779a286cf523950858ac2d40a323f08be",
        "code": "urn:trainline:renfe:loc:71801",
        "locationType": "station",
        "name": "Barcelona Sants",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      },
      "bcf99cd8db086d9276fbd1f779de8518c788a985": {
        "id": "bcf99cd8db086d9276fbd1f779de8518c788a985",
        "code": "urn:trainline:ouigospaindirect:loc:7160000",
        "locationType": "station",
        "name": "Madrid Atocha",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      },
      "78b2929ef342ed1b110c95ef007387183964a1a9": {
        "id": "78b2929ef342ed1b110c95ef007387183964a1a9",
        "code": "urn:trainline:ouigospaindirect:loc:7171801",
        "locationType": "station",
        "name": "Barcelona Sants",
        "timezone": "Europe/Madrid",
        "countryCode": "ES"
      }
    },
    "fareTypes": {
      "6b590c45d073865ee628ef6946a52243e7c42b1c": {
        "id": "6b590c45d073865ee628ef6946a52243e7c42b1c",
        "code": "urn:trainline:ilsa:fare:1435fc2163fe12f2d633cb5b9e43ddf5",
        "name": "Inicial",
        "conditionsSummary": "Billete no reembolsable. Admite cambios hasta 30 min antes de la salida con un gasto de gestión de 15 €. Si el precio del nuevo billete es superior, deberá abonarse la diferencia. En caso de pérdida del tren, no es posible volver a reservar. Este billete incluye viajes gratuitos en trenes de Cercanías hasta 4 horas antes de la salida y 4 horas después de la llegada."
      },
      "2abae3ff617ee510f90a9ced2c72839d1be169de": {
        "id": "2abae3ff617ee510f90a9ced2c72839d1be169de",
        "code": "urn:trainline:ilsa:fare:1fea8c83138b174ec1e4a3085d54a9ed",
        "name": "Inicial Superior",
        "conditionsSummary": "Admite cambios gratis hasta 30 min antes de la salida. Los cambios de fecha requieren abonar la diferencia del precio de la tarifa. Si se pierde el tren, es posible volver a reservar dentro de las 2 horas siguientes por 30 €. Reembolsable hasta 7 días antes de la salida con una deducción del 15 %, y desde los 7 días hasta 30 minutos antes de la salida con una deducción del 25 %. Este billete incluye viajes gratuitos en trenes de Cercanías hasta 4 horas antes de la salida y 4 horas después de la llegada."
      },
      "7182499a56e04c6710cf1f7f9bf0d611c861e6e6": {
        "id": "7182499a56e04c6710cf1f7f9bf0d611c861e6e6",
        "code": "urn:trainline:ilsa:fare:fe8c1e4e8ad8e85f53fa24254c2f56c7",
        "name": "Espacio Silencio",
        "conditionsSummary": "Admite cambios gratis hasta 30 min antes de la salida. Los cambios de fecha requieren abonar la diferencia del precio de la tarifa. Si se pierde el tren, es posible volver a reservar en las 2 horas siguientes por 30 €. Reembolsable hasta 7 días antes de la salida con una deducción del 70 %, y desde los 7 días hasta 30 minutos antes de la salida con una deducción del 75 %. Este billete incluye viajes gratuitos en los trenes de Cercanías hasta 4 horas antes de la salida y 4 horas después de la llegada."
      },
      "8d8f569fbe4422ab3d7f2f98ffade7471dc06d76": {
        "id": "8d8f569fbe4422ab3d7f2f98ffade7471dc06d76",
        "code": "urn:trainline:ilsa:fare:b797c6645ec343429d8a681dd2b5ee9e",
        "name": "Infinita",
        "conditionsSummary": "Admite cambios gratis hasta 30 min antes de la salida. Los cambios de fecha requieren abonar la diferencia del precio de la tarifa. Si se pierde el tren, es posible volver a reservar dentro de las 2 horas siguientes por 30 €. Reembolsable hasta 7 días antes de la salida con una deducción del 15 %, y desde los 7 días hasta 30 minutos antes de la salida con una deducción del 25 %. Este billete incluye viajes gratuitos en trenes de Cercanías hasta 4 horas antes de la salida y 4 horas después de la llegada."
      },
      "c024621d513a99a59e0f7cd05ff85ec535732f4b": {
        "id": "c024621d513a99a59e0f7cd05ff85ec535732f4b",
        "code": "urn:trainline:ilsa:fare:aa4d0b671816d7f545ca71b09d39a5c7",
        "name": "Infinita Bistró",
        "conditionsSummary": "Admite cambios gratis hasta 30 min antes de la salida. Los cambios de fecha requieren abonar la diferencia del precio de la tarifa. Si se pierde el tren, es posible volver a reservar dentro de las 2 horas siguientes por 10 €. Reembolsable hasta 7 días antes de la salida con una deducción del 5 %, y desde los 7 días hasta 24 horas antes de la salida con una deducción del 10 %. Deducción del 30 % si se cancela en un plazo de 24 horas previas a la salida. El cambio en el nombre de pasajero está permitido sin coste adicional. Este billete incluye viajes gratuitos en trenes de Cercanías hasta 4 horas antes de la salida y 4 horas después de la llegada."
      },
      "ef1231e6415f7e51869722b9c2698d1d6217698d": {
        "id": "ef1231e6415f7e51869722b9c2698d1d6217698d",
        "code": "urn:trainline:renfe:fare:decd7542f90d700d94f0edbe0ee4f36d",
        "name": "Básico",
        "conditionsSummary": "El billete solo permite un cambio con un cargo de 10 € hasta 24 horas antes de la hora de salida. Si el nuevo billete es más caro, se abonará la diferencia. Billete no reembolsable. El billete incluye gratuitamente un Combinado Cercanías para viajar en trenes Cercanías (sin límite de zonas) durante las 4 horas previas a la salida del tren y hasta 4 horas después de la llegada del tren."
      },
      "f861ccde8f17e68b69254164c157d7953333a95d": {
        "id": "f861ccde8f17e68b69254164c157d7953333a95d",
        "code": "urn:trainline:renfe:fare:fc4bb8323db8a267f209af2c83df4b40",
        "name": "Elige",
        "conditionsSummary": "Primer cambio antes de la salida gratis, resto de cambios por un coste de 10 €. Si el precio del nuevo billete es superior, se abonará la diferencia. Reembolsable con una deducción del 30 % hasta 5 minutos antes de la salida. Este billete incluye un Combinado Cercanías gratis para viajar en trenes Cercanías (sin límite de zonas) durante las 4 horas previas a la salida del tren y hasta 4 horas después de la llegada del tren."
      },
      "30f781fb2d11c75ab4072c53e7bf49d4e55ca6ab": {
        "id": "30f781fb2d11c75ab4072c53e7bf49d4e55ca6ab",
        "code": "urn:trainline:renfe:fare:96d490ea2653855e4d96b313c1e126f1",
        "name": "Elige Confort",
        "conditionsSummary": "Primer cambio antes de la salida gratis, resto de cambios por un coste de 10 €. Si el precio del nuevo billete es superior, se abonará la diferencia. Reembolsable con una deducción del 30 % hasta 5 minutos antes de la salida. Este billete incluye un Combinado Cercanías gratis para viajar en trenes Cercanías (sin límite de zonas) durante las 4 horas previas a la salida del tren y hasta 4 horas después de la llegada del tren."
      },
      "4d69c967c223b0420c6bee9077be2d2488ee6f3d": {
        "id": "4d69c967c223b0420c6bee9077be2d2488ee6f3d",
        "code": "urn:trainline:renfe:fare:f9d7ed79b79506f15ecb9919d1374b0f",
        "name": "Prémium",
        "conditionsSummary": "Admite cambios gratuitamente antes de la salida y reembolso íntegro hasta 7 días antes de la salida. Desde los 7 días y hasta 5 minutos antes de la salida, se aplica una deducción del 5 % del precio del billete. Este billete incluye un Combinado Cercanías gratis para viajar en trenes Cercanías (sin límite de zonas) durante las 4 horas previas a la salida del tren y hasta 4 horas después de la llegada del tren."
      },
      "b58b71adb2242034df01356fe2c964c53ca7eaba": {
        "id": "b58b71adb2242034df01356fe2c964c53ca7eaba",
        "code": "urn:trainline:ouigospaindirect:fare:d8d4bc5cbd03491fff60c601e9bf0d20",
        "name": "Esencial",
        "conditionsSummary": "Admite cambios para el mismo trayecto hasta 30 minutos antes de la salida pagando unos gastos de gestión por pasajero y trayecto del 30 % del precio del billete original (excluidas las opciones adicionales), con un límite de 30 €, y la diferencia de tarifa u opciones con el nuevo billete, si la hubiera. No reembolsable. El billete debe estar impreso o descargado en la aplicación y presentado para su inspección junto con un documento de identidad. Se solicita a los pasajeros estar en la zona de embarque al menos 30 minutos antes de la salida del tren. La puerta de embarque cierra 5 minutos antes de la salida. Equipaje incluido: 1 equipaje de mano (máx. 36 x 27 x 15 cm) y 1 equipaje de cabina (máx. 55 x 35 x 25 cm) por pasajero."
      },
      "1d27e86c72f176af76ad4c438d2bf9a3ba3f47e8": {
        "id": "1d27e86c72f176af76ad4c438d2bf9a3ba3f47e8",
        "code": "urn:trainline:ouigospaindirect:fare:3a4252c701fa533f55853861ffb8111a",
        "name": "OUIGO Plus",
        "conditionsSummary": "Admite cambios para el mismo trayecto hasta 30 minutos antes de la salida pagando unos gastos de gestión por pasajero y trayecto del 30 % del precio del billete original (excluidas las opciones adicionales), con un límite de 30 €, y la diferencia de tarifa u opciones con el nuevo billete, si la hubiera. No reembolsable. El billete debe estar impreso o descargado en la aplicación y presentado para su inspección junto con un documento de identidad. Se solicita a los pasajeros estar en la zona de embarque al menos 30 minutos antes de la salida del tren. La puerta de embarque cierra 5 minutos antes de la salida. Equipaje incluido: 1 equipaje de mano (máx. 36 x 27 x 15 cm), 1 equipaje de cabina (máx. 55 x 35 x 25 cm) y 1 equipaje extra (<2 m y 30 kg) por pasajero."
      },
      "ea824e89588f691edc12041eda46e2ba37d1a4aa": {
        "id": "ea824e89588f691edc12041eda46e2ba37d1a4aa",
        "code": "urn:trainline:ouigospaindirect:fare:6acd7dbe622aed4c7d0a90ec7183cb69",
        "name": "OUIGO Max",
        "conditionsSummary": "Admite cambios para el mismo trayecto hasta 30 minutos antes de la salida pagando unos gastos de gestión por pasajero y trayecto del 30 % del precio del billete original (excluidas las opciones adicionales), con un límite de 30 €, y la diferencia de tarifa u opciones con el nuevo billete, si la hubiera. No reembolsable.El billete debe imprimirse o descargarse desde la aplicación y presentarse para su inspección con un documento de identidad. Se solicita a los pasajeros estar en la zona de embarque al menos 30 minutos antes de la salida del tren. La puerta de embarque cierra 5 minutos antes de la salida. Acceso al servicio de entretenimiento premium. Equipaje incluido: 1 equipaje de mano (máx. 36 x 27 x 15 cm), 1 equipaje de cabina (máx. 55 x 35 x 25 cm) y 1 equipaje extra (máx. 200 cm y 25 kg) por pasajero."
      }
    }
  }
};

/** What `GET /api/locations-search/v2/search` answers: the shape the page reads. Only Madrid's code (6663) was seen live; the other codes and the airport are made up. */
export const LOCATIONS_FIXTURE: unknown = {
  searchLocations: [
    { code: "urn:trainline:generic:loc:6663", name: "Madrid", locationType: "city", countryCode: "ES" },
    { code: "urn:trainline:generic:loc:4916", name: "Madrid Atocha", locationType: "station", countryCode: "ES" },
    { code: "urn:trainline:generic:loc:4917", name: "Madrid Chamartín", locationType: "station", countryCode: "ES" },
    { code: "urn:trainline:generic:loc:11111", name: "Madrid Airport", locationType: "airport" },
  ],
};
