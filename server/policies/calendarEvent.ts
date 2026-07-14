import { CalendarEvent, User, Team } from "@server/models";
import { allow } from "./cancan";
import { and, isTeamModel, or } from "./utils";

allow(User, "createCalendarEvent", Team, isTeamModel);

allow(User, "read", CalendarEvent, (actor, event) =>
  isTeamModel(actor, event?.createdBy)
);

allow(User, ["update", "delete"], CalendarEvent, (actor, event) =>
  and(
    isTeamModel(actor, event?.createdBy),
    or(actor.isAdmin, actor?.id === event?.createdById)
  )
);
