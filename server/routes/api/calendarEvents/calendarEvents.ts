import Router from "koa-router";
import { Op, Transaction, type WhereOptions } from "sequelize";
import auth from "@server/middlewares/authentication";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import { transaction } from "@server/middlewares/transaction";
import validate from "@server/middlewares/validate";
import { CalendarEvent, Collection, Document } from "@server/models";
import { authorize } from "@server/policies";
import { presentCalendarEvent, presentPolicies } from "@server/presenters";
import type { APIContext } from "@server/types";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import pagination from "../middlewares/pagination";
import * as T from "./schema";

const router = new Router();

router.post(
  "calendarEvents.create",
  rateLimiter(RateLimiterStrategy.TenPerMinute),
  auth(),
  validate(T.CalendarEventsCreateSchema),
  transaction(),
  async (ctx: APIContext<T.CalendarEventsCreateReq>) => {
    const { title, start, end, allDay, recurrence, documentId, collectionId } =
      ctx.input.body;
    const { user } = ctx.state.auth;
    const { transaction } = ctx.state;

    authorize(user, "createCalendarEvent", user.team);

    if (documentId) {
      const document = await Document.findByPk(documentId, {
        userId: user.id,
        transaction,
      });
      authorize(user, "read", document);
    }

    if (collectionId) {
      const collection = await Collection.findByPk(collectionId, {
        userId: user.id,
        transaction,
      });
      authorize(user, "read", collection);
    }

    const event = await CalendarEvent.createWithCtx(ctx, {
      title,
      start,
      end: end ?? null,
      allDay: allDay ?? false,
      recurrence: recurrence ?? null,
      documentId: documentId ?? null,
      collectionId: collectionId ?? null,
      teamId: user.teamId,
      createdById: user.id,
    });
    event.createdBy = user;

    ctx.body = {
      data: presentCalendarEvent(event),
      policies: presentPolicies(user, [event]),
    };
  }
);

router.post(
  "calendarEvents.info",
  auth(),
  validate(T.CalendarEventsInfoSchema),
  async (ctx: APIContext<T.CalendarEventsInfoReq>) => {
    const { id } = ctx.input.body;
    const { user } = ctx.state.auth;

    const event = await CalendarEvent.findByPk(id, { rejectOnEmpty: true });
    authorize(user, "read", event);

    ctx.body = {
      data: presentCalendarEvent(event),
      policies: presentPolicies(user, [event]),
    };
  }
);

router.post(
  "calendarEvents.list",
  auth(),
  validate(T.CalendarEventsListSchema),
  pagination(),
  async (ctx: APIContext<T.CalendarEventsListReq>) => {
    const { sort, direction, start, end, documentId, collectionId } =
      ctx.input.body;
    const { user } = ctx.state.auth;

    const dateFilter =
      start || end
        ? {
            start: {
              ...(start ? { [Op.gte]: start } : {}),
              ...(end ? { [Op.lte]: end } : {}),
            },
          }
        : {};

    const where: WhereOptions<CalendarEvent> = {
      teamId: user.teamId,
      ...(documentId ? { documentId } : {}),
      ...(collectionId ? { collectionId } : {}),
      ...dateFilter,
    };

    const events = await CalendarEvent.findAll({
      where,
      order: [[sort, direction]],
      offset: ctx.state.pagination.offset,
      limit: ctx.state.pagination.limit,
    });

    ctx.body = {
      pagination: ctx.state.pagination,
      data: events.map(presentCalendarEvent),
      policies: presentPolicies(user, events),
    };
  }
);

router.post(
  "calendarEvents.update",
  rateLimiter(RateLimiterStrategy.TenPerMinute),
  auth(),
  validate(T.CalendarEventsUpdateSchema),
  transaction(),
  async (ctx: APIContext<T.CalendarEventsUpdateReq>) => {
    const {
      id,
      title,
      start,
      end,
      allDay,
      recurrence,
      documentId,
      collectionId,
    } = ctx.input.body;
    const { user } = ctx.state.auth;
    const { transaction } = ctx.state;

    const event = await CalendarEvent.findByPk(id, {
      transaction,
      lock: { level: Transaction.LOCK.UPDATE, of: CalendarEvent },
      rejectOnEmpty: true,
    });
    authorize(user, "update", event);

    await event.updateWithCtx(ctx, {
      ...(title !== undefined ? { title } : {}),
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
      ...(allDay !== undefined ? { allDay } : {}),
      ...(recurrence !== undefined ? { recurrence } : {}),
      ...(documentId !== undefined ? { documentId } : {}),
      ...(collectionId !== undefined ? { collectionId } : {}),
    });

    ctx.body = {
      data: presentCalendarEvent(event),
      policies: presentPolicies(user, [event]),
    };
  }
);

router.post(
  "calendarEvents.delete",
  rateLimiter(RateLimiterStrategy.TenPerMinute),
  auth(),
  validate(T.CalendarEventsDeleteSchema),
  transaction(),
  async (ctx: APIContext<T.CalendarEventsDeleteReq>) => {
    const { id } = ctx.input.body;
    const { user } = ctx.state.auth;
    const { transaction } = ctx.state;

    const event = await CalendarEvent.findByPk(id, {
      transaction,
      lock: { level: Transaction.LOCK.UPDATE, of: CalendarEvent },
      rejectOnEmpty: true,
    });
    authorize(user, "delete", event);

    await event.destroyWithCtx(ctx);

    ctx.body = {
      success: true,
    };
  }
);

export default router;
