import type { GtfsFiles } from "../gtfs.js";

/**
 * A tiny synthetic timetable, written by hand for the tests. It has the shapes
 * Renfe's feed has — single-digit hours, a train that arrives after midnight,
 * a service added and one removed through `calendar_dates` — and nothing copied
 * from Renfe's files.
 *
 * Dates: 2026-12-07 is a Monday, 2026-12-09 a Wednesday, 2026-12-12 a Saturday.
 */
export const GTFS_FIXTURE: GtfsFiles = {
  stops: [
    "stop_id,stop_code,stop_name,stop_lat,stop_lon",
    "60000,,Madrid-Puerta de Atocha,40.4,-3.69",
    "17000,,Madrid-Chamartín-Clara Campoamor,40.47,-3.68",
    "71801,,Barcelona-Sants,41.37,2.14",
    "65000,,Zaragoza-Delicias,41.65,-0.91",
    '31412,,"Alcalá de Henares, Estación",40.48,-3.36',
    "11111,,Cádiz,36.53,-6.29",
  ].join("\n"),
  routes: ["route_id,route_short_name,route_long_name", "R1,AVE,", "R2,,Larga Distancia Nocturno"].join("\n"),
  trips: [
    "route_id,service_id,trip_id,trip_headsign,trip_short_name",
    "R1,WEEK,00100-WEEK,,00100",
    "R1,WEEK,00101-WEEK,,00101",
    "R2,ALL,00200-ALL,,00200",
    "R1,SAT,00300-SAT,,00300",
    "R1,WEEK,00400-WEEK,,00400",
    "R1,NOSTOP,00500-NOSTOP,,00500",
    "R1,ALL,00600-ALL,,00600",
  ].join("\n"),
  stop_times: [
    // 00100 is deliberately out of stop order, with a blank line between rows.
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type",
    "00100-WEEK,9:30:00,9:32:00,65000,2,0,0",
    "00100-WEEK,8:00:00,8:00:00,60000,1,0,1",
    "",
    "00100-WEEK,11:15:00,11:15:00,71801,3,1,0",
    "00101-WEEK,15:00:00,15:00:00,71801,1,0,1",
    "00101-WEEK,17:40:00,17:40:00,60000,2,1,0",
    "00200-ALL,23:30:00,23:30:00,17000,1,0,1",
    "00200-ALL,25:10:00,25:10:00,71801,2,1,0",
    "00300-SAT,14:00:00,14:00:00,60000,1,0,1",
    "00300-SAT,17:05:00,17:05:00,71801,2,1,0",
    "00400-WEEK,6:05:00,6:05:00,60000,1,0,1",
    "00400-WEEK,8:50:00,8:50:00,71801,2,1,0",
    // Does not take up passengers at Atocha, so it is no option from there.
    "00500-NOSTOP,10:00:00,10:00:00,60000,1,1,1",
    "00500-NOSTOP,12:00:00,12:00:00,71801,2,1,0",
    "00600-ALL,12:00:00,12:00:00,11111,1,0,1",
    "00600-ALL,14:00:00,14:00:00,60000,2,1,0",
  ].join("\n"),
  calendar: [
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
    "WEEK,1,1,1,1,1,0,0,20261201,20261231",
    "ALL,1,1,1,1,1,1,1,20261201,20261231",
    "SAT,0,0,0,0,0,0,0,20261201,20261231",
    "NOSTOP,1,1,1,1,1,1,1,20261201,20261231",
  ].join("\n"),
  calendar_dates: [
    "service_id,date,exception_type",
    "SAT,20261212,1",
    // The WEEK service does not run on Wednesday the 9th.
    "WEEK,20261209,2",
  ].join("\n"),
};
