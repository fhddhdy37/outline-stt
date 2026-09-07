import { observable } from "mobx";
import User from "~/models/User";
import Document from "./Document";
import Model from "./base/Model";
import Field from "./decorators/Field";
import Relation from "./decorators/Relation";

class CalendarEvent extends Model {
  static modelName = "CalendarEvent";

  /** The title of the event. */
  @Field
  @observable
  title: string;

  /** The start date and time of the event as an ISO string. */
  @Field
  @observable
  start: string;

  /** The end date and time of the event as an ISO string, if it has one. */
  @Field
  @observable
  end: string | null;

  /** Whether the event spans the entire day without a specific time. */
  @Field
  @observable
  allDay: boolean;

  /** The recurrence rule for the event, if it repeats. */
  @Field
  @observable
  recurrence: string | null;

  /** The document ID this event is associated with, if any. */
  @Field
  @observable
  documentId: string | null;

  /** The collection ID this event belongs to, if any. */
  @Field
  @observable
  collectionId: string | null;

  /** The document that this event is associated with. */
  @Relation(() => Document, { onDelete: "cascade" })
  document?: Document;

  /** The user who created this event. */
  @Relation(() => User)
  createdBy: User;

  /** The ID of the user who created this event. */
  createdById: string;
}

export default CalendarEvent;
