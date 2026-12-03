// Advance by calendar months, clamping to the last day of the target month.
export function addCalendarMonths(date, months) {
    const result = new Date(date);
    const day = result.getDate();
    result.setDate(1);
    result.setMonth(result.getMonth() + months);
    const end = new Date(result);
    end.setMonth(end.getMonth() + 1, 0);
    result.setDate(Math.min(day, end.getDate()));
    return result;
}

export const calendarDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

export function creationDate(record) {
    const raw = record.createdAtRaw;
    if (raw != null && raw !== '') {
        const date = raw.toDate?.() ?? new Date(raw);
        if (Number.isFinite(+date)) return date;
    }
    const match = /^(\d{2})\.(\d{2})\.(\d{2})(?::|$)/.exec(record.createdAt ?? '');
    if (!match) return null;
    const [, day, month, year] = match.map(Number);
    const date = new Date(2000 + year, month - 1, day);
    return date.getDate() === day && date.getMonth() === month - 1 ? date : null;
}

export function earliestCreation(records) {
    let earliest = null;
    for (const record of records) {
        const date = creationDate(record);
        if (date && (!earliest || date < earliest)) earliest = date;
    }
    return earliest;
}

export function formatTableAge(created, today = new Date()) {
    if (!created || !Number.isFinite(+created) || calendarDay(created) > calendarDay(today)) return '';
    let months = (today.getFullYear() - created.getFullYear()) * 12 + today.getMonth() - created.getMonth();
    if (calendarDay(addCalendarMonths(created, months)) > calendarDay(today)) months--;
    const days = calendarDay(today) - calendarDay(addCalendarMonths(created, months));
    const years = Math.floor(months / 12);
    return [years && `${years}y`, months % 12 && `${months % 12}m`, days && `${days}d`].filter(Boolean).join(' ') || '0d';
}
