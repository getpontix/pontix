/**
 * Real-time feeds in the shape Renfe publishes them, written by hand: GTFS-RT
 * rendered as JSON, so 64-bit values are strings and optional fields are
 * simply absent. The trip ids match `GTFS_FIXTURE`, except the commuter one,
 * which the long-distance timetable does not know.
 *
 * Madrid is UTC+1 in December, so 07:04Z reads 08:04 on the platform.
 */
const at = (isoInstant: string): string => String(Date.parse(isoInstant) / 1000);

export const FEED_TIMESTAMP = at("2026-12-07T07:00:00Z");

export const TRIP_UPDATES = {
  header: { gtfsRealtimeVersion: "2.0", timestamp: at("2026-12-07T07:00:00Z") },
  entity: [
    {
      id: "TUUPDATE_4143J24722C1",
      tripUpdate: {
        trip: { tripId: "4143J24722C1", scheduleRelationship: "SCHEDULED" },
        // The bogus, almost-a-day-early delay Renfe's commuter feed has been seen to send.
        stopTimeUpdate: [{ arrival: { delay: -85560, time: at("2026-12-07T07:01:00Z") }, stopId: "60911" }],
        delay: -85560,
      },
    },
    { id: "no-trip", tripUpdate: { stopTimeUpdate: [] } },
    { id: "not-an-update" },
  ],
};

export const TRIP_UPDATES_LD = {
  header: { gtfsRealtimeVersion: "2.0", timestamp: at("2026-12-07T07:00:20Z") },
  entity: [
    {
      id: "TUUPDATE_00100-WEEK",
      tripUpdate: {
        trip: { tripId: "00100-WEEK", scheduleRelationship: "SCHEDULED" },
        stopTimeUpdate: [
          { arrival: { delay: 240, time: at("2026-12-07T08:34:00Z") }, stopId: "65000" },
          { departure: { delay: 300, time: at("2026-12-07T10:20:00Z") }, stopId: "71801" },
          { stopId: "99999" },
        ],
        delay: 240,
      },
    },
    {
      id: "TUUPDATE_00101-WEEK",
      tripUpdate: { trip: { tripId: "00101-WEEK" }, stopTimeUpdate: [], delay: 0 },
    },
    {
      id: "TUUPDATE_00200-ALL",
      tripUpdate: {
        trip: { tripId: "00200-ALL" },
        stopTimeUpdate: [{ arrival: { delay: 3060, time: at("2026-12-07T08:00:00Z") }, stopId: "71801" }],
        delay: 3060,
      },
    },
    {
      id: "TUUPDATE_00400-WEEK",
      tripUpdate: {
        trip: { tripId: "00400-WEEK" },
        // No overall delay: the first stop that has one stands in for it.
        stopTimeUpdate: [{ arrival: { delay: -180, time: at("2026-12-07T07:50:00Z") }, stopId: "71801" }],
      },
    },
  ],
};

export const VEHICLE_POSITIONS = {
  header: { timestamp: at("2026-12-07T07:00:00Z") },
  entity: [
    {
      id: "VP_C1-24722",
      vehicle: {
        trip: { tripId: "4143J24722C1" },
        position: { latitude: 38.329018, longitude: -0.5086223 },
        currentStatus: "INCOMING_AT",
        timestamp: at("2026-12-07T06:59:50Z"),
        stopId: "62109",
      },
    },
    { id: "VP_no_position", vehicle: { trip: { tripId: "00100-WEEK" } } },
  ],
};

export const ALERTS = {
  header: { timestamp: at("2026-12-07T07:00:00Z") },
  entity: [
    {
      id: "AVISO_1",
      alert: {
        activePeriod: [{ start: at("2026-12-07T05:00:00Z") }],
        informedEntity: [{ routeId: "10T0011C4" }, { routeId: "10T0012C4" }, { routeId: "10T0011C4" }],
        descriptionText: {
          translation: [
            { text: "Delays on line C4 near Getafe", language: "en" },
            { text: "#Madc4 retrasos por una avería en Getafe Sector 3", language: "es" },
          ],
        },
      },
    },
    {
      id: "AVISO_2",
      alert: {
        activePeriod: [{ start: at("2026-12-06T05:00:00Z") }],
        informedEntity: [{ stopId: "10101" }],
        descriptionText: { translation: [{ text: "ASCENSOR 3 fuera de servicio.\r\nLINEA C10", language: "es" }] },
      },
    },
    {
      id: "AVISO_ENDED",
      alert: {
        activePeriod: [{ start: at("2026-12-01T05:00:00Z"), end: at("2026-12-02T05:00:00Z") }],
        descriptionText: { translation: [{ text: "Obras terminadas en Atocha", language: "es" }] },
      },
    },
    { id: "AVISO_EMPTY", alert: { informedEntity: [{ routeId: "X" }] } },
  ],
};
