import CalendarEvent from "~/models/CalendarEvent";
import type RootStore from "./RootStore";
import Store from "./base/Store";

export default class CalendarEventsStore extends Store<CalendarEvent> {
  constructor(rootStore: RootStore) {
    super(rootStore, CalendarEvent);
    this.apiEndpoint = "calendarEvents";
  }

  /**
   * Returns the loaded events that overlap the given date range.
   *
   * @param start the inclusive start of the range.
   * @param end the inclusive end of the range.
   * @returns the events overlapping the range, ordered by start date.
   */
  inRange = (start: Date, end: Date): CalendarEvent[] =>
    this.orderedData
      .filter((event) => {
        const eventStart = new Date(event.start);
        const eventEnd = new Date(event.end ?? event.start);
        return eventStart <= end && eventEnd >= start;
      })
      .sort((a, b) => (a.start < b.start ? -1 : 1));
}
