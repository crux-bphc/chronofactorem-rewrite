import { titleCase } from "@/lib/titleCase";
import type { TimetableSectionType } from "@/utils/timetable";
import { buildTimetableGrid } from "@/utils/timetableGrid";

const TZID = "Asia/Kolkata";
const BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA"];
const FALLBACK_WEEKS = 18;

const VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  `TZID:${TZID}`,
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0530",
  "TZOFFSETTO:+0530",
  "TZNAME:IST",
  "END:STANDARD",
  "END:VTIMEZONE",
];

const pad = (n: number) => String(n).padStart(2, "0");

const localStamp = (y: number, m: number, d: number, h: number, min: number) =>
  `${y}${pad(m)}${pad(d)}T${pad(h)}${pad(min)}00`;

const utcStamp = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

const escapeText = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");

function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const charSize = new TextEncoder().encode(char).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (size + charSize > limit) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += charSize;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function istDay(instant: Date): Date {
  const ist = new Date(instant.getTime() + 330 * 60_000);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()),
  );
}

function istToday(now: Date) {
  const date = istDay(now);
  return { date, weekday: (date.getUTCDay() + 6) % 7 };
}

export type IcsExam = {
  code: string;
  kind: "MIDSEM" | "COMPRE";
  start: Date;
  end: Date;
};

export function parseExamTimes(examTimes: string[]): IcsExam[] {
  return examTimes.flatMap((entry) => {
    const [code, kind, start, end] = entry.split("|");
    const s = new Date(start);
    const e = new Date(end);
    if (
      (kind !== "MIDSEM" && kind !== "COMPRE") ||
      Number.isNaN(s.getTime()) ||
      Number.isNaN(e.getTime())
    )
      return [];
    return [{ code, kind, start: s, end: e }];
  });
}

export function buildIcs({
  name,
  timetableId,
  sections,
  examTimes,
  now = new Date(),
}: {
  name: string;
  timetableId: string;
  sections: TimetableSectionType[];
  examTimes: string[];
  now?: Date;
}): string {
  const { cells } = buildTimetableGrid(sections);
  const exams = parseExamTimes(examTimes);
  const stamp = utcStamp(now);
  const today = istToday(now);

  const firstCompre = exams
    .filter((e) => e.kind === "COMPRE" && e.start > now)
    .reduce<Date | undefined>(
      (min, e) => (min === undefined || e.start < min ? e.start : min),
      undefined,
    );
  const until = firstCompre
    ? utcStamp(new Date(istDay(firstCompre).getTime() - 330 * 60_000 - 1000))
    : utcStamp(
        new Date(today.date.getTime() + FALLBACK_WEEKS * 7 * 86_400_000),
      );

  const midsemDays = exams
    .filter((e) => e.kind === "MIDSEM")
    .flatMap((e) => [istDay(e.start).getTime(), istDay(e.end).getTime()]);
  const midsemFrom = midsemDays.length > 0 ? Math.min(...midsemDays) : 0;
  const midsemTo = midsemDays.length > 0 ? Math.max(...midsemDays) : -1;

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CRUx//Chronofactorem//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    `X-WR-TIMEZONE:${TZID}`,
    ...VTIMEZONE,
  ];

  for (const cell of cells) {
    const offset = (cell.day - today.weekday + 7) % 7;
    const first = new Date(today.date.getTime() + offset * 86_400_000);
    const y = first.getUTCFullYear();
    const m = first.getUTCMonth() + 1;
    const d = first.getUTCDate();
    const startHour = 8 + cell.hour;
    const endHour = startHour + cell.span - 1;
    const sectionLabel = `${cell.type}${cell.number}`;
    const skipped: string[] = [];
    for (let t = first.getTime(); t <= midsemTo; t += 7 * 86_400_000) {
      if (t < midsemFrom) continue;
      const day = new Date(t);
      skipped.push(
        localStamp(
          day.getUTCFullYear(),
          day.getUTCMonth() + 1,
          day.getUTCDate(),
          startHour,
          0,
        ),
      );
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:${timetableId}-${cell.id}-${cell.day}-${cell.hour}@chrono.crux-bphc.com`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${TZID}:${localStamp(y, m, d, startHour, 0)}`,
      `DTEND;TZID=${TZID}:${localStamp(y, m, d, endHour, 50)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[cell.day]};UNTIL=${until}`,
      ...(skipped.length > 0
        ? [`EXDATE;TZID=${TZID}:${skipped.join(",")}`]
        : []),
      `SUMMARY:${escapeText(`${cell.courseId} ${sectionLabel} · ${titleCase(cell.name)}`)}`,
      `LOCATION:${escapeText(cell.room)}`,
      `DESCRIPTION:${escapeText(
        [
          titleCase(cell.name),
          `Section: ${sectionLabel}`,
          cell.instructors.length > 0
            ? `Instructors: ${cell.instructors.join(", ")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )}`,
      "END:VEVENT",
    );
  }

  const nameOf = new Map(sections.map((s) => [s.courseId, s.name]));
  for (const exam of exams) {
    const courseName = nameOf.get(exam.code);
    const kindLabel = exam.kind === "MIDSEM" ? "Midsem" : "Compre";
    lines.push(
      "BEGIN:VEVENT",
      `UID:${timetableId}-${exam.code.replace(/\s+/g, "")}-${exam.kind}@chrono.crux-bphc.com`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${utcStamp(exam.start)}`,
      `DTEND:${utcStamp(exam.end)}`,
      `SUMMARY:${escapeText(`${kindLabel}: ${exam.code}${courseName ? ` · ${titleCase(courseName)}` : ""}`)}`,
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

export function downloadIcs(args: Parameters<typeof buildIcs>[0]): void {
  const blob = new Blob([buildIcs(args)], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${args.name.replace(/[^\w-]+/g, "_") || "timetable"}.ics`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
