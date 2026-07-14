import type { InferAttributes, InferCreationAttributes } from "sequelize";
import {
  DataType,
  Column,
  ForeignKey,
  BelongsTo,
  Table,
  Length,
  DefaultScope,
} from "sequelize-typescript";
import Collection from "./Collection";
import Document from "./Document";
import Team from "./Team";
import User from "./User";
import IdModel from "./base/IdModel";
import Fix from "./decorators/Fix";

@DefaultScope(() => ({
  include: [
    {
      model: User,
      as: "createdBy",
      paranoid: false,
    },
  ],
}))
@Table({ tableName: "calendarEvents", modelName: "calendarEvent" })
@Fix
class CalendarEvent extends IdModel<
  InferAttributes<CalendarEvent>,
  Partial<InferCreationAttributes<CalendarEvent>>
> {
  @Length({
    max: 256,
    msg: `title must be 256 characters or less`,
  })
  @Column(DataType.STRING)
  title: string;

  @Column(DataType.DATE)
  start: Date;

  @Column(DataType.DATE)
  end: Date | null;

  @Column(DataType.BOOLEAN)
  allDay: boolean;

  @Column(DataType.JSONB)
  recurrence: string | Record<string, unknown> | null;

  // associations

  @BelongsTo(() => User, "createdById")
  createdBy: User;

  @ForeignKey(() => User)
  @Column(DataType.UUID)
  createdById: string;

  @BelongsTo(() => Document, "documentId")
  document?: Document | null;

  @ForeignKey(() => Document)
  @Column(DataType.UUID)
  documentId?: string | null;

  @BelongsTo(() => Collection, "collectionId")
  collection?: Collection | null;

  @ForeignKey(() => Collection)
  @Column(DataType.UUID)
  collectionId?: string | null;

  @BelongsTo(() => Team, "teamId")
  team: Team;

  @ForeignKey(() => Team)
  @Column(DataType.UUID)
  teamId: string;
}

export default CalendarEvent;
