/**
 * Trimmed captures of Fotocasa's own pages (2026-12-13, no account): the `__initial_props__` JSON of a rental search
 * (Madrid), a sale search (Valencia) and two listings, cut to the fields the connector reads and shortened.
 * Scrubbed: the one private advertiser is a made-up name with an invented phone and email, and no real private
 * person's name, phone or email is kept.
 */

export const RENT_CARDS = [
  {
    "id": 190003842,
    "detail": {
      "es-ES": "/es/alquiler/vivienda/madrid-capital/calefaccion/190003842/d"
    },
    "rawPrice": 1100,
    "periodicityId": 3,
    "address": {
      "district": "Tetuán",
      "neighborhood": "Berruguete",
      "zipCode": "28039",
      "municipality": "Madrid",
      "province": "Madrid",
      "city": "Madrid"
    },
    "buildingType": "Flat",
    "buildingSubtype": "Flat",
    "features": [
      {
        "key": "heating",
        "value": 3
      },
      {
        "key": "bathrooms",
        "value": 1
      },
      {
        "key": "rooms",
        "value": 2
      },
      {
        "key": "surface",
        "value": 45
      }
    ],
    "description": "CONTRATO DE TEMPORADA. Ideal para estudiantes. Vivienda2 alquila coqueto apartamento sin dormitorio independiente, en el madrileño Barrio de",
    "clientType": "professional",
    "clientAlias": "VIVIENDA2",
    "coordinates": {
      "latitude": 40.4585,
      "longitude": -3.7034
    },
    "date": {
      "timestamp": 1781719229590
    },
    "location": "Juan del Risco , Berruguete",
    "isTemporaryRental": true
  },
  {
    "id": 189209462,
    "detail": {
      "es-ES": "/es/alquiler/vivienda/madrid/aire-acondicionado-calefaccion-ascensor-amueblado-television/189209462/d"
    },
    "rawPrice": 905,
    "periodicityId": 3,
    "address": {
      "district": "Tetuán",
      "neighborhood": "Berruguete",
      "zipCode": "28039",
      "municipality": "Madrid",
      "province": "Madrid",
      "city": "Madrid"
    },
    "buildingType": "Flat",
    "buildingSubtype": "Flat",
    "features": [
      {
        "key": "air_conditioner",
        "value": 1
      },
      {
        "key": "heating",
        "value": 3
      },
      {
        "key": "elevator",
        "value": 13
      },
      {
        "key": "furnished",
        "value": 19
      },
      {
        "key": "bathrooms",
        "value": 1
      },
      {
        "key": "floor",
        "value": 10
      },
      {
        "key": "rooms",
        "value": 2
      },
      {
        "key": "surface",
        "value": 45
      }
    ],
    "description": "¡NO ESPERES A QUE LO ALQUILEN! HAZ TU PRE-RESERVA POR 500€ Y GANA PRIORIDAD.\n\nREALIZAMOS VISITAS VIRTUALES PARA QUE PUEDAS VER CIENTOS DE PR",
    "clientType": "professional",
    "clientAlias": "YOUHOMEY",
    "coordinates": {
      "latitude": 40.4552,
      "longitude": -3.7029
    },
    "date": {
      "timestamp": 1774459150893
    },
    "location": "Calle de Bravo Murillo, Berruguete",
    "isTemporaryRental": false
  },
  {
    "id": 188436459,
    "detail": {
      "es-ES": "/es/alquiler/vivienda/madrid-capital/amueblado/188436459/d"
    },
    "rawPrice": 1300,
    "periodicityId": 3,
    "address": {
      "district": "Chamberí",
      "neighborhood": "Trafalgar",
      "zipCode": "28010",
      "municipality": "Madrid",
      "province": "Madrid",
      "city": "Madrid"
    },
    "buildingType": "Flat",
    "buildingSubtype": "Flat",
    "features": [
      {
        "key": "furnished",
        "value": 19
      },
      {
        "key": "bathrooms",
        "value": 1
      },
      {
        "key": "rooms",
        "value": 2
      },
      {
        "key": "surface",
        "value": 65
      }
    ],
    "description": "Piso reformado en Chamberí, muy luminoso. Llamar al 612 34 56 78 o escribir a ana.ejemplo@example.com para visitarlo.",
    "clientType": "particular",
    "clientAlias": "ANA EJEMPLO",
    "coordinates": {
      "latitude": 40.4299,
      "longitude": -3.7012
    },
    "date": {
      "timestamp": 1767022784503
    },
    "location": "Calle de Luchana, Trafalgar",
    "isTemporaryRental": false
  }
];

export const SALE_CARD = {
  "id": 190394890,
  "detail": {
    "es-ES": "/es/comprar/vivienda/valencia-capital/aire-acondicionado/190394890/d"
  },
  "rawPrice": 158000,
  "periodicityId": 0,
  "address": {
    "district": "Benicalap",
    "neighborhood": "Barrio de Benicalap",
    "zipCode": "46025",
    "municipality": "Valencia",
    "province": "Valencia",
    "city": "Valencia"
  },
  "buildingType": "Flat",
  "buildingSubtype": "Flat",
  "features": [
    {
      "key": "air_conditioner",
      "value": 1
    },
    {
      "key": "antiquity",
      "value": 7
    },
    {
      "key": "bathrooms",
      "value": 1
    },
    {
      "key": "floor",
      "value": 3
    },
    {
      "key": "surface",
      "value": 54
    }
  ],
  "description": "000PMA158 ¡REFORMADO A ESTRENAR! MAGNÍFICO, BONITO Y MUY LUMINOSO QUE TE ENCANTARÁ\n\nRecién reformado y muy bonito, es la oportunidad ideal t",
  "clientType": "professional",
  "clientAlias": "HOGARABITAT SERVICIOS INMOBILIARIOS",
  "coordinates": {
    "latitude": 39.4939,
    "longitude": -0.3915
  },
  "date": {
    "timestamp": 1785784644713
  },
  "location": "Calle Pintor Matarana, Barrio de Benicalap",
  "isTemporaryRental": false
};

export const RENT_DETAIL_PROPS = {
  "propertyTitle": "Estudio de alquiler en Diego de León",
  "realEstateAdDetailEntityV2": {
    "propertyId": 190570056,
    "transactionTypeId": 3,
    "creationDate": "2026-08-27T14:30:46.623",
    "description": "HousinGo presenta, alquiler de temporada, su exclusivo paquete de estudios en alquiler. Ofreciendo un contrato de temporada de media y corta estancia, brindando flexibilidad y comodidad. Estos estudios se encuentran en una finca privilegiada con múltiples opciones de alojamiento. Dispone de pisos exteriores con vistas",
    "address": {
      "street": {
        "name": "Diego de León",
        "type": null,
        "number": 0
      },
      "neighborhood": "Castellana",
      "municipality": "Barrio de Salamanca",
      "locality": "Madrid",
      "province": "Madrid",
      "zipCode": "28006",
      "coordinates": {
        "lat": 40.4351,
        "lng": -3.6849
      },
      "isExact": false
    },
    "price": {
      "amount": 1850,
      "amountDrop": 0,
      "periodicity": 3
    },
    "features": [
      {
        "type": "ELEVATOR",
        "value": "YES"
      },
      {
        "type": "FURNISHED",
        "value": "YES"
      }
    ],
    "extraFeatures": [
      "Aire acondicionado",
      "Armarios",
      "Calefacción",
      "Zona comunitaria",
      "Ascensor",
      "Amueblado",
      "Puerta Blindada",
      "Cocina Equipada"
    ],
    "isTemporaryRental": true,
    "uris": [
      {
        "language": "es_ES",
        "value": "/es/alquiler/vivienda/madrid-capital/aire-acondicionado-calefaccion-zona-comunitaria-ascensor-amueblado/190570056/d"
      }
    ],
    "agency": {
      "type": "professional",
      "alias": "HOUSINGO BY DAVID DE GEA",
      "name": "HousinGo Real Estate Consultants, Sociedad Limitada"
    }
  },
  "realEstate": {
    "buildingType": "Flat",
    "buildingSubtype": "Study",
    "features": {
      "rooms": 0,
      "bathrooms": 1,
      "surface": 35
    },
    "featuresList": [
      {
        "label": "typology",
        "literal": "FEATURES.TYPOLOGY",
        "value": "study"
      },
      {
        "label": "orientation",
        "literal": "FEATURES.ORIENTATION",
        "value": "Este"
      },
      {
        "label": "antiquity",
        "literal": "FEATURES.ANTIQUITY",
        "value": "50 a 70 años"
      }
    ]
  }
};

export const SALE_DETAIL_PROPS = {
  "propertyTitle": "Piso en venta en Calle Pintor Matarana",
  "realEstateAdDetailEntityV2": {
    "propertyId": 190394890,
    "transactionTypeId": 1,
    "creationDate": "2026-08-03T19:17:24.713",
    "description": "000PMA158 ¡REFORMADO A ESTRENAR! MAGNÍFICO, BONITO Y MUY LUMINOSO QUE TE ENCANTARÁ\n\nRecién reformado y muy bonito, es la oportunidad ideal tanto para inversión como para uso propio. Es un local comercial reformado como vivienda con cambio de uso en proceso. Consta de un espacio diáfano con una preciosa cocina americana",
    "address": {
      "street": {
        "name": "Calle Pintor Matarana",
        "type": null,
        "number": 0
      },
      "neighborhood": "Barrio de Benicalap",
      "municipality": "Benicalap",
      "locality": "Valencia",
      "province": "Valencia",
      "zipCode": "46025",
      "coordinates": {
        "lat": 39.4939,
        "lng": -0.3915
      },
      "isExact": false
    },
    "price": {
      "amount": 158000,
      "amountDrop": 0,
      "periodicity": 0
    },
    "features": [
      {
        "type": "ELEVATOR",
        "value": "NO"
      },
      {
        "type": "FURNISHED",
        "value": "NO"
      }
    ],
    "extraFeatures": [
      "Aire acondicionado"
    ],
    "isTemporaryRental": false,
    "uris": [
      {
        "language": "es_ES",
        "value": "/es/comprar/vivienda/valencia-capital/aire-acondicionado/190394890/d"
      }
    ],
    "agency": {
      "type": "professional",
      "alias": "HOGARABITAT SERVICIOS INMOBILIARIOS",
      "name": "HOGARABITAT SERVICIOS INMOBILIARIOS SOCIEDAD LIMITADA"
    }
  },
  "realEstate": {
    "buildingType": "Flat",
    "buildingSubtype": "Flat",
    "features": {
      "rooms": 0,
      "bathrooms": 1,
      "surface": 54
    },
    "featuresList": [
      {
        "label": "typology",
        "literal": "FEATURES.TYPOLOGY",
        "value": "flat"
      },
      {
        "label": "conservationState",
        "literal": "FEATURES.CONSERVATIONSTATE",
        "value": "Reformado"
      },
      {
        "label": "antiquity",
        "literal": "FEATURES.ANTIQUITY",
        "value": "50 a 70 años"
      },
      {
        "label": "floor",
        "literal": "FEATURES.FLOOR",
        "value": "Bajos"
      }
    ]
  }
};

/** A page the way the site serves it: the data in a JSON script, and no other markup the connector reads. */
export function pageHtml(props: unknown): string {
  return `<!DOCTYPE html><html lang="es"><head><title>fotocasa</title></head><body><div id="root"></div><script type="application/json" id="__initial_props__">${JSON.stringify(props)}</script></body></html>`;
}

/** A results page with these cards and this match total. */
export function searchProps(cards: readonly unknown[], count: number): unknown {
  return { initialSearch: { params: {}, result: { count, realEstates: cards, adjacentRealEstates: [], hasResults: cards.length > 0 } } };
}

export const RENT_PAGE_HTML = pageHtml(searchProps(RENT_CARDS, 170));
export const SALE_PAGE_HTML = pageHtml(searchProps([SALE_CARD], 1443));
export const RENT_DETAIL_HTML = pageHtml(RENT_DETAIL_PROPS);
export const SALE_DETAIL_HTML = pageHtml(SALE_DETAIL_PROPS);
/** What the site serves for an id under the other operation: a search page, with no listing in it. */
export const NOT_FOUND_HTML = pageHtml(searchProps([], 8550));
