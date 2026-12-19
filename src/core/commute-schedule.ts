const COMMUTE_DEPARTURE_WEEKDAY = 2; // Tuesday (0 = Sun .. 6 = Sat)
const COMMUTE_DEPARTURE_HOUR = 9;

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const ADDRESS_TIMEZONES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:uk|united kingdom|england|scotland|wales|northern ireland|london|manchester|edinburgh|birmingham|bristol|leeds|glasgow)\b/i,
    'Europe/London',
  ],
  [/\b(?:ireland|dublin|cork|galway)\b/i, 'Europe/Dublin'],
  [/\b(?:france|paris|lyon|marseille)\b/i, 'Europe/Paris'],
  [/\b(?:germany|berlin|munich|frankfurt|hamburg)\b/i, 'Europe/Berlin'],
  [/\b(?:netherlands|amsterdam|rotterdam|utrecht)\b/i, 'Europe/Amsterdam'],
  [/\b(?:spain|madrid|barcelona)\b/i, 'Europe/Madrid'],
  [/\b(?:italy|milan|rome)\b/i, 'Europe/Rome'],
  [/\b(?:switzerland|zurich|geneva)\b/i, 'Europe/Zurich'],
  [/\b(?:sweden|stockholm)\b/i, 'Europe/Stockholm'],
  [/\b(?:poland|warsaw|krakow)\b/i, 'Europe/Warsaw'],
  [
    /\b(?:new york|boston|washington,?\s*dc|philadelphia|atlanta|miami|toronto|montreal|,\s*(?:ny|ma|dc|pa|nj|ga|fl|va|nc|on|qc)\b)/i,
    'America/New_York',
  ],
  [/\b(?:chicago|austin|dallas|houston|minneapolis|,\s*(?:il|tx|mn|wi)\b)/i, 'America/Chicago'],
  [/\b(?:denver|salt lake|phoenix|,\s*(?:co|ut)\b)/i, 'America/Denver'],
  [
    /\b(?:san francisco|los angeles|seattle|san jose|palo alto|mountain view|vancouver|,\s*(?:ca|wa|or|bc)\b)/i,
    'America/Los_Angeles',
  ],
  [/\b(?:singapore)\b/i, 'Asia/Singapore'],
  [/\b(?:tokyo|osaka|japan)\b/i, 'Asia/Tokyo'],
  [/\b(?:sydney|melbourne|canberra)\b/i, 'Australia/Sydney'],
  [/\b(?:india|bengaluru|bangalore|mumbai|delhi|hyderabad)\b/i, 'Asia/Kolkata'],
];

export function inferTimezoneFromAddresses(
  addresses: readonly string[],
  fallbackTimeZone?: string,
): string {
  for (const raw of addresses) {
    for (const [pattern, timeZone] of ADDRESS_TIMEZONES) {
      if (pattern.test(raw)) return timeZone;
    }
  }
  const resolved = fallbackTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return resolved || 'UTC';
}

export function nextTuesdayNineAmUtc(now: Date = new Date(), timeZone = 'UTC'): string {
  const safeZone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const current = datePartsInTimeZone(now, safeZone);
  const daysAhead = (COMMUTE_DEPARTURE_WEEKDAY - current.weekday + 7) % 7 || 7;
  const targetDayUtc = new Date(Date.UTC(current.year, current.month - 1, current.day + daysAhead));
  const targetLocalAsUtc = Date.UTC(
    targetDayUtc.getUTCFullYear(),
    targetDayUtc.getUTCMonth(),
    targetDayUtc.getUTCDate(),
    COMMUTE_DEPARTURE_HOUR,
    0,
    0,
  );
  const firstOffset = timeZoneOffsetMs(new Date(targetLocalAsUtc), safeZone);
  const finalOffset = timeZoneOffsetMs(new Date(targetLocalAsUtc - firstOffset), safeZone);
  return new Date(targetLocalAsUtc - finalOffset).toISOString();
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function datePartsInTimeZone(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);

  const valueOf = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    year: Number(valueOf('year')),
    month: Number(valueOf('month')),
    day: Number(valueOf('day')),
    hour: Number(valueOf('hour')),
    minute: Number(valueOf('minute')),
    second: Number(valueOf('second')),
    weekday: WEEKDAY_INDEX[valueOf('weekday')] ?? 0,
  };
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const local = datePartsInTimeZone(date, timeZone);
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return (
    localAsUtc -
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
    )
  );
}
