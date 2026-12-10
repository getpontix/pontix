/**
 * Small cuts of the real payloads, fetched on 2026-12-10 from
 * https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes
 * with `Accept: application/json`. Keys and number formats are untouched (decimal
 * commas, `IDPovincia`, `Longitud (WGS84)`); only the number of stations is cut.
 *
 * One exception: station 99999 is an edited copy of 1053 with `Tipo Venta` R and
 * a lower price, because the live data held no restricted-sale station that day.
 */

export const FECHA = "10/12/2026 18:03:43";

/** `/Listados/ProductosPetroliferos/`: a bare array, no envelope. */
export const PRODUCTS = [
  {
    "IDProducto": "1",
    "NombreProducto": "Gasolina 95 E5",
    "NombreProductoAbreviatura": "G95E5"
  },
  {
    "IDProducto": "23",
    "NombreProducto": "Gasolina 95 E10",
    "NombreProductoAbreviatura": "G95E10"
  },
  {
    "IDProducto": "20",
    "NombreProducto": "Gasolina 95 E5 Premium",
    "NombreProductoAbreviatura": "G95E5+"
  },
  {
    "IDProducto": "3",
    "NombreProducto": "Gasolina 98 E5",
    "NombreProductoAbreviatura": "G98E5"
  },
  {
    "IDProducto": "4",
    "NombreProducto": "Gasóleo A habitual",
    "NombreProductoAbreviatura": "GOA"
  },
  {
    "IDProducto": "5",
    "NombreProducto": "Gasóleo Premium",
    "NombreProductoAbreviatura": "GOA+"
  },
  {
    "IDProducto": "17",
    "NombreProducto": "Gases licuados del petróleo",
    "NombreProductoAbreviatura": "GLP"
  },
  {
    "IDProducto": "22",
    "NombreProducto": "Hidrógeno",
    "NombreProductoAbreviatura": "H2"
  }
];

/** `/Listados/Provincias/`: a bare array, and the id key is misspelled `IDPovincia`. */
export const PROVINCES = [
  {
    "IDPovincia": "01",
    "IDCCAA": "16",
    "Provincia": "ARABA/ÁLAVA",
    "CCAA": "País Vasco"
  },
  {
    "IDPovincia": "33",
    "IDCCAA": "03",
    "Provincia": "ASTURIAS",
    "CCAA": "Asturias"
  },
  {
    "IDPovincia": "07",
    "IDCCAA": "04",
    "Provincia": "BALEARS (ILLES)",
    "CCAA": "Baleares"
  },
  {
    "IDPovincia": "39",
    "IDCCAA": "06",
    "Provincia": "CANTABRIA",
    "CCAA": "Cantabria"
  },
  {
    "IDPovincia": "28",
    "IDCCAA": "13",
    "Provincia": "MADRID",
    "CCAA": "Madrid"
  }
];

/** `/EstacionesTerrestres/FiltroProducto/4` (Gasoleo A): one `PrecioProducto` per station. */
export const DIESEL_ROWS = [
  {"C.P.":"39010","Dirección":"AVENIDA VALDECILLA, 10","Horario":"L-D: 24H","Latitud":"43,458028","Localidad":"SANTANDER","Longitud (WGS84)":"-3,828917","Margen":"D","Municipio":"Santander","PrecioProducto":"1,769","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"MOEVE","Tipo Venta":"P","IDEESS":"1000","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39004","Dirección":"PLAZA MATIAS MONTERO, S/N","Horario":"L-D: 08:00-16:00","Latitud":"43,462667","Localidad":"SANTANDER","Longitud (WGS84)":"-3,796361","Margen":"N","Municipio":"Santander","PrecioProducto":"1,755","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"REPSOL","Tipo Venta":"P","IDEESS":"1053","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"ISLA DEL OLEO 19 - POL. IND. NUEVA MONTAÑA","Horario":"L-D: 24H","Latitud":"43,441722","Localidad":"SANTANDER","Longitud (WGS84)":"-3,847056","Margen":"D","Municipio":"Santander","PrecioProducto":"1,459","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"BEROIL","Tipo Venta":"P","IDEESS":"9632","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"CALLE C/ GUTIÉRREZ SOLANA, 10","Horario":"L-D: 24H","Latitud":"43,461194","Localidad":"SANTANDER","Longitud (WGS84)":"-3,836278","Margen":"D","Municipio":"Santander","PrecioProducto":"1,479","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"PLENERGY","Tipo Venta":"P","IDEESS":"16433","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"CALLE FAUSTINO CAVADAS, 32","Horario":"L-D: 24H","Latitud":"43,440417","Localidad":"SANTANDER","Longitud (WGS84)":"-3,858750","Margen":"D","Municipio":"Santander","PrecioProducto":"1,479","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"PETROPRIX","Tipo Venta":"P","IDEESS":"14940","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39300","Dirección":"AVDA. FERNANDEZ VALLEJO, 12","Horario":"L-D: 07:00-23:00","Latitud":"43,343792","Localidad":"TORRELAVEGA","Longitud (WGS84)":"-4,046338","Margen":"N","Municipio":"Torrelavega","PrecioProducto":"1,539","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"RUYCOPETROL, S.L.","Tipo Venta":"P","IDEESS":"1015","IDMunicipio":"5830","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39600","Dirección":"AU A-10, 5","Horario":"L-D: 07:00-23:00","Latitud":"43,412444","Localidad":"MALIAÑO","Longitud (WGS84)":"-3,836333","Margen":"D","Municipio":"Camargo","PrecioProducto":"1,795","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"REPSOL","Tipo Venta":"P","IDEESS":"1035","IDMunicipio":"5759","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39004","Dirección":"PLAZA MATIAS MONTERO, S/N","Horario":"L-D: 08:00-16:00","Latitud":"43,462667","Localidad":"SANTANDER","Longitud (WGS84)":"-3,796361","Margen":"N","Municipio":"Santander","PrecioProducto":"1,399","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"COOPERATIVA (restricted, edited copy)","Tipo Venta":"R","IDEESS":"99999","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
];

/** `/EstacionesTerrestres/`: every product on every station, an empty string where it is not sold. */
export const FULL_ROWS = [
  {"C.P.":"39010","Dirección":"AVENIDA VALDECILLA, 10","Horario":"L-D: 24H","Latitud":"43,458028","Localidad":"SANTANDER","Longitud (WGS84)":"-3,828917","Margen":"D","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,769","Precio Gasoleo B":"1,625","Precio Gasoleo Premium":"1,874","Precio Gasolina 95 E5":"1,559","Precio Gasolina 98 E5":"1,694","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"MOEVE","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"1000","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39004","Dirección":"PLAZA MATIAS MONTERO, S/N","Horario":"L-D: 08:00-16:00","Latitud":"43,462667","Localidad":"SANTANDER","Longitud (WGS84)":"-3,796361","Margen":"N","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,755","Precio Gasolina 95 E5":"1,575","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"REPSOL","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"1053","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"ISLA DEL OLEO 19 - POL. IND. NUEVA MONTAÑA","Horario":"L-D: 24H","Latitud":"43,441722","Localidad":"SANTANDER","Longitud (WGS84)":"-3,847056","Margen":"D","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,459","Precio Gasolina 95 E5":"1,199","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"BEROIL","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"9632","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"CALLE C/ GUTIÉRREZ SOLANA, 10","Horario":"L-D: 24H","Latitud":"43,461194","Localidad":"SANTANDER","Longitud (WGS84)":"-3,836278","Margen":"D","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,479","Precio Gasolina 95 E5":"1,199","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"PLENERGY","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"16433","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39011","Dirección":"CALLE FAUSTINO CAVADAS, 32","Horario":"L-D: 24H","Latitud":"43,440417","Localidad":"SANTANDER","Longitud (WGS84)":"-3,858750","Margen":"D","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,479","Precio Gasolina 95 E5":"1,199","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"PETROPRIX","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"14940","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39300","Dirección":"AVDA. FERNANDEZ VALLEJO, 12","Horario":"L-D: 07:00-23:00","Latitud":"43,343792","Localidad":"TORRELAVEGA","Longitud (WGS84)":"-4,046338","Margen":"N","Municipio":"Torrelavega","Precio Adblue":"","Precio Gasoleo A":"1,539","Precio Gasolina 95 E5":"1,329","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"dm","Rótulo":"RUYCOPETROL, S.L.","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"1015","IDMunicipio":"5830","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39600","Dirección":"AU A-10, 5","Horario":"L-D: 07:00-23:00","Latitud":"43,412444","Localidad":"MALIAÑO","Longitud (WGS84)":"-3,836333","Margen":"D","Municipio":"Camargo","Precio Adblue":"","Precio Diésel Renovable":"1,905","Precio Gasoleo A":"1,795","Precio Gasolina 95 E5":"1,585","Precio Gasolina 98 E5":"1,685","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"REPSOL","Tipo Venta":"P","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"1035","IDMunicipio":"5759","IDProvincia":"39","IDCCAA":"06"},
  {"C.P.":"39004","Dirección":"PLAZA MATIAS MONTERO, S/N","Horario":"L-D: 08:00-16:00","Latitud":"43,462667","Localidad":"SANTANDER","Longitud (WGS84)":"-3,796361","Margen":"N","Municipio":"Santander","Precio Adblue":"","Precio Gasoleo A":"1,399","Precio Gasolina 95 E5":"1,575","Precio Hidrogeno":"","Provincia":"CANTABRIA","Remisión":"OM","Rótulo":"COOPERATIVA (restricted, edited copy)","Tipo Venta":"R","% BioEtanol":"0,0","% Éster metílico":"0,0","IDEESS":"99999","IDMunicipio":"5819","IDProvincia":"39","IDCCAA":"06"},
];

export const DIESEL_PAYLOAD = {
  Fecha: FECHA,
  ListaEESSPrecio: DIESEL_ROWS,
  Nota: "Archivo de un producto en todas las estaciones de servicio.",
  ResultadoConsulta: "OK",
};

export const FULL_PAYLOAD = {
  Fecha: FECHA,
  ListaEESSPrecio: FULL_ROWS,
  Nota: "Archivo de todos los productos en todas las estaciones de servicio.",
  ResultadoConsulta: "OK",
};
