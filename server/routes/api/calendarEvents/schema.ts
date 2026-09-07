import { z } from "zod";
import { BaseSchema } from "../schema";

const BaseIdSchema = z.object({
  /** CalendarEvent Id */
  id: z.uuid(),
});

const CalendarEventsSortParamsSchema = z.object({
  /** Specifies the attributes by which events will be sorted in the list */
  sort: z
    .string()
    .refine((val) => ["createdAt", "updatedAt", "start"].includes(val))
    .prefault("start"),

  /** Specifies the sort order with respect to sort field */
  direction: z
    .string()
    .optional()
    .transform((val) => (val !== "ASC" ? "DESC" : val)),
});

/** Recurrence may be provided as an rrule string or a structured object. */
const RecurrenceSchema = z.union([
  z.string(),
  z.record(z.string(), z.unknown()),
]);

export const CalendarEventsCreateSchema = BaseSchema.extend({
  body: z.object({
    /** Title of the event */
    title: z.string().max(256),
    /** Start date/time of the event */
    start: z.coerce.date(),
    /** End date/time of the event */
    end: z.coerce.date().nullish(),
    /** Whether the event spans the entire day */
    allDay: z.boolean().optional(),
    /** Recurrence rule for the event */
    recurrence: RecurrenceSchema.nullish(),
    /** Document the event is associated with */
    documentId: z.uuid().nullish(),
    /** Collection the event is associated with */
    collectionId: z.uuid().nullish(),
  }),
});

export type CalendarEventsCreateReq = z.infer<
  typeof CalendarEventsCreateSchema
>;

export const CalendarEventsUpdateSchema = BaseSchema.extend({
  body: BaseIdSchema.extend({
    /** Title of the event */
    title: z.string().max(256).optional(),
    /** Start date/time of the event */
    start: z.coerce.date().optional(),
    /** End date/time of the event */
    end: z.coerce.date().nullish(),
    /** Whether the event spans the entire day */
    allDay: z.boolean().optional(),
    /** Recurrence rule for the event */
    recurrence: RecurrenceSchema.nullish(),
    /** Document the event is associated with */
    documentId: z.uuid().nullish(),
    /** Collection the event is associated with */
    collectionId: z.uuid().nullish(),
  }),
});

export type CalendarEventsUpdateReq = z.infer<
  typeof CalendarEventsUpdateSchema
>;

export const CalendarEventsInfoSchema = BaseSchema.extend({
  body: BaseIdSchema,
});

export type CalendarEventsInfoReq = z.infer<typeof CalendarEventsInfoSchema>;

export const CalendarEventsListSchema = BaseSchema.extend({
  body: CalendarEventsSortParamsSchema.extend({
    /** Only include events starting on or after this date */
    start: z.coerce.date().optional(),
    /** Only include events starting on or before this date */
    end: z.coerce.date().optional(),
    /** Id of a document to list events for */
    documentId: z.uuid().nullish(),
    /** Id of a collection to list events for */
    collectionId: z.uuid().nullish(),
  }),
});

export type CalendarEventsListReq = z.infer<typeof CalendarEventsListSchema>;

export const CalendarEventsDeleteSchema = BaseSchema.extend({
  body: BaseIdSchema,
});

export type CalendarEventsDeleteReq = z.infer<
  typeof CalendarEventsDeleteSchema
>;
