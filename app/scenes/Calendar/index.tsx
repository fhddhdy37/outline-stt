import { format, parse, startOfWeek, getDay } from "date-fns";
import { enUS } from "date-fns/locale";
import { observer } from "mobx-react";
import { CalendarIcon } from "outline-icons";
import { useCallback, useMemo } from "react";
import {
  Calendar as BigCalendar,
  dateFnsLocalizer,
  Views,
} from "react-big-calendar";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import Heading from "~/components/Heading";
import Scene from "~/components/Scene";
import useRequest from "~/hooks/useRequest";
import useStores from "~/hooks/useStores";
import "react-big-calendar/lib/css/react-big-calendar.css";

const locales = {
  "en-US": enUS,
};

const localizer = dateFnsLocalizer({
  format,
  parse,
  startOfWeek,
  getDay,
  locales,
});

interface CalendarDisplayEvent {
  /** The identifier of the underlying event. */
  id: string;
  /** The title displayed for the event. */
  title: string;
  /** The start date of the event. */
  start: Date;
  /** The end date of the event. */
  end: Date;
  /** Whether the event spans the entire day. */
  allDay: boolean;
}

/**
 * Renders the top-level calendar screen, displaying the team's calendar events
 * in a month, week, day, or agenda view.
 *
 * @returns the calendar scene.
 */
function Calendar() {
  const { calendarEvents } = useStores();
  const { t } = useTranslation();

  const fetchEvents = useCallback(
    () => calendarEvents.fetchPage(),
    [calendarEvents]
  );

  useRequest(fetchEvents, true);

  const events = useMemo<CalendarDisplayEvent[]>(
    () =>
      calendarEvents.orderedData.map((event) => ({
        id: event.id,
        title: event.title,
        start: new Date(event.start),
        end: new Date(event.end ?? event.start),
        allDay: event.allDay,
      })),
    [calendarEvents.orderedData]
  );

  return (
    <Scene icon={<CalendarIcon />} title={t("Calendar")}>
      <Heading>{t("Calendar")}</Heading>
      <CalendarContainer>
        <BigCalendar
          localizer={localizer}
          events={events}
          startAccessor="start"
          endAccessor="end"
          defaultView={Views.MONTH}
          views={[Views.MONTH, Views.WEEK, Views.DAY, Views.AGENDA]}
        />
      </CalendarContainer>
    </Scene>
  );
}

const CalendarContainer = styled.div`
  height: calc(100vh - 200px);
`;

export default observer(Calendar);
