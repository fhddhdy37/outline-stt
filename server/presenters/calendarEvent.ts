import type { CalendarEvent } from "@server/models";
import presentUser from "./user";

/**
 * Serialize a calendar event into a plain JSON object suitable for the API.
 *
 * @param event - the calendar event model to present.
 * @returns the serialized calendar event.
 */
export default function presentCalendarEvent(event: CalendarEvent) {
  return {
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    recurrence: event.recurrence,
    documentId: event.documentId,
    collectionId: event.collectionId,
    teamId: event.teamId,
    createdById: event.createdById,
    createdBy: event.createdBy ? presentUser(event.createdBy) : undefined,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}
