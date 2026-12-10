/**
 * Replies of Renfe's sales site, trimmed from anonymous captures of 2026-12-10 (Santander to Madrid, 17 December 2026).
 * Only the fields the connector reads are kept, and two journeys with two fares each: a direct Intercity and a
 * connection (Regional, then AVE). Nothing here is personal data: the search is anonymous.
 */

/** What a DWR call returns: a script that hands the value to a callback. */
export function dwrReply(batchId: string, value: string): string {
  return `throw 'allowScriptTagRemoting is false.';\n(function(){\nvar r=window.dwr._[0];\n//#DWR-INSERT\n//#DWR-REPLY\nr.handleCallback("${batchId}","0",${value});\n})();\n`;
}

export const GENERATE_ID_REPLY = dwrReply("0", '"mAJpGyiZWqnmvayN0tKtd$New0q"');

/** The object literal of trainEnlacesManager.getTrainsList. */
export const TRAINS_LITERAL =
  "{listadoTrenes:[{codigoEstacionOrigen:\"14223\",codigoEstacionDestino:\"17000\",descripcionEstacionOrigen:\"SANTANDER\",descripcionEstacionDestino:\"MADRID-CHAMART\\u00CDN-CLARA CAMPOAMOR\",fechaOrigen:\"17/12/2026\",hayError:false,cdgoError:null,listviajeViewEnlaceBean:[{horaSalida:\"07:05\",horaLlegada:\"11:19\",duracionViaje:\"4 horas 14 minutos\",duracionViajeTotalEnMinutos:254,directo:true,completo:false,razonNoDisponible:\"8\",tarifaMinima:\"40,05\",tipoTrenUno:\"Intercity\",tipoTrenDos:null,tiempoTrasbordo:0,duracionTrasbordo:\"\",codigoEstacionOrigen:\"14223\",codigoEstacionDestino:\"17000\",descripcionEstacionOrigen:\"SANTANDER\",descripcionEstacionDestino:\"MADRID-CHAMART\\u00CDN-CLARA CAMPOAMOR\",tarifasDisponibles:[{codigoTarifa:\"N1010\",precioTarifa:\"40,05\",prestaciones:[\"Permite 1 cambio hasta 24 horas antes (10 &#128; + diferencia de precio)\",\"Cambio de titular con coste\",\"No reembolsable\",\"Equipaje: hasta 3 bultos (m\\u00E1x.25kg)\"],tarifaTramoCombViewBean:[{cdgoTarifa:\"N1010\",cdgoTren:\"04072\"}],titulo:\"B\\u00E1sico\"},{codigoTarifa:\"N2010\",precioTarifa:\"44,05\",prestaciones:[\"Un cambio gratuito, siguientes 10 &#128;\",\"Cambio de titular con coste\",\"Cambio por p\\u00E9rdida de tren con coste\",\"Reembolsable 70%\",\"Equipaje: hasta 3 bultos (m\\u00E1x.25kg)\"],tarifaTramoCombViewBean:[{cdgoTarifa:\"N2010\",cdgoTren:\"04072\"}],titulo:\"Elige\"}]},{horaSalida:\"09:20\",horaLlegada:\"15:00\",duracionViaje:\"5 horas 40 minutos\",duracionViajeTotalEnMinutos:340,directo:false,completo:false,razonNoDisponible:\"8\",tarifaMinima:\"53,5\",tipoTrenUno:\"Regional\",tipoTrenDos:\"AVE\",tiempoTrasbordo:3600,duracionTrasbordo:\"1 hora 0 minutos\",codigoEstacionOrigen:\"14223\",codigoEstacionDestino:\"17000\",descripcionEstacionOrigen:\"SANTANDER\",descripcionEstacionDestino:\"MADRID-CHAMART\\u00CDN-CLARA CAMPOAMOR\",tarifasDisponibles:[{codigoTarifa:\"N1010\",precioTarifa:\"53,5\",prestaciones:[\"Permite 1 cambio hasta 24 horas antes (10 &#128; + diferencia de precio)\",\"Cambio de titular con coste\",\"No reembolsable\",\"Equipaje: hasta 3 bultos (m\\u00E1x.25kg)\"],tarifaTramoCombViewBean:[{cdgoTarifa:\"VR010\",cdgoTren:\"18102\"},{cdgoTarifa:\"N1010\",cdgoTren:\"04110\"}],titulo:\"B\\u00E1sico\"},{codigoTarifa:\"N2010\",precioTarifa:\"57,1\",prestaciones:[\"Un cambio gratuito, siguientes 10 &#128;\",\"Cambio de titular con coste\",\"Cambio por p\\u00E9rdida de tren con coste\",\"Reembolsable 70%\",\"Equipaje: hasta 3 bultos (m\\u00E1x.25kg)\"],tarifaTramoCombViewBean:[{cdgoTarifa:\"VR010\",cdgoTren:\"18102\"},{cdgoTarifa:\"N2010\",cdgoTren:\"04110\"}],titulo:\"Elige\"}]}]}]}";

export const TRAINS_REPLY = dwrReply("1", TRAINS_LITERAL);
