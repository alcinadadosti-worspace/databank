/**
 * Holiday Sync Service
 * Fetches Brazilian public holidays from Nager.Date API
 * https://date.nager.at/
 */

import * as queries from '../models/queries';
import { isHoliday as isStaticHoliday } from '../config/constants';

/** Every unit of the company is in Alagoas: other states' holidays don't apply */
const OWN_STATE = 'BR-AL';

export interface NagerHoliday {
  date: string;          // YYYY-MM-DD
  localName: string;     // Name in local language (Portuguese)
  name: string;          // Name in English
  countryCode: string;   // BR
  fixed: boolean;        // Whether the date is fixed every year
  global: boolean;       // Whether it's a national holiday
  counties: string[] | null; // State codes (e.g., ["BR-SP"])
  launchYear: number | null;
  types: string[];       // ["Public", "Bank", "School", etc.]
}

interface SyncResult {
  year: number;
  fetched: number;
  created: number;
  skipped: number;
  errors: string[];
}

const NAGER_API_BASE = 'https://date.nager.at/api/v3';

/**
 * Fetch public holidays for Brazil from Nager.Date API
 */
export async function fetchBrazilianHolidays(year: number): Promise<NagerHoliday[]> {
  const url = `${NAGER_API_BASE}/publicholidays/${year}/BR`;

  console.log(`[holiday-sync] Fetching holidays for ${year} from ${url}`);

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Failed to fetch holidays: ${response.status} ${response.statusText}`);
  }

  const holidays = await response.json() as NagerHoliday[];
  console.log(`[holiday-sync] Fetched ${holidays.length} holidays for ${year}`);

  return holidays;
}

/**
 * Map Nager holiday type to our holiday type
 */
function mapHolidayType(holiday: NagerHoliday): 'national' | 'state' | 'municipal' {
  if (holiday.global) {
    return 'national';
  }
  if (holiday.counties && holiday.counties.length > 0) {
    return 'state';
  }
  return 'national';
}

export type SyncSkipReason = 'not_public' | 'other_state' | 'sunday' | 'static_list' | 'already_registered';

/**
 * Why a holiday from the API must not be created (null = create it).
 * - holidays of other states (e.g. BR-SP's July 9) would become a day off for everyone;
 * - a Sunday is already off for the Mon–Sat teams, and the Loja Sustentável (which
 *   works Sundays) only stops for a holiday the RH registers (e.g. Easter);
 * - the static list (constants) and the panel already have most national holidays,
 *   under other names ("Tiradentes" × "Dia de Tiradentes"): compared by date, and by
 *   month/day for the recurring ones. A city's municipal holiday doesn't count, since
 *   it covers only some people.
 */
export function syncSkipReason(holiday: NagerHoliday, existing: queries.Holiday[]): SyncSkipReason | null {
  if (!holiday.types.includes('Public')) return 'not_public';
  if (!holiday.global && !(holiday.counties ?? []).includes(OWN_STATE)) return 'other_state';
  if (new Date(holiday.date + 'T12:00:00Z').getUTCDay() === 0) return 'sunday';
  if (isStaticHoliday(holiday.date)) return 'static_list';
  const monthDay = holiday.date.slice(5);
  const registered = existing.some(h => !queries.isPartialHoliday(h)
    && (h.date === holiday.date || (h.recurring && h.date.slice(5) === monthDay)));
  return registered ? 'already_registered' : null;
}

/**
 * Sync holidays for a specific year
 */
export async function syncHolidaysForYear(year: number): Promise<SyncResult> {
  const result: SyncResult = {
    year,
    fetched: 0,
    created: 0,
    skipped: 0,
    errors: [],
  };

  try {
    const holidays = await fetchBrazilianHolidays(year);
    result.fetched = holidays.length;
    // Read once; what this run creates goes in too, so the API's duplicates stop here
    const existing = [...await queries.getAllHolidays()];

    for (const holiday of holidays) {
      try {
        const skip = syncSkipReason(holiday, existing);
        if (skip) {
          console.log(`[holiday-sync] Skipping (${skip}): ${holiday.localName} (${holiday.date})`);
          result.skipped++;
          continue;
        }

        // Insert new holiday
        const holidayType = mapHolidayType(holiday);
        const recurring = holiday.fixed; // recurring if fixed date
        const { id } = await queries.insertHoliday(
          holiday.date,
          holiday.localName,
          holidayType,
          recurring
        );
        existing.push({
          id, date: holiday.date, name: holiday.localName, type: holidayType, recurring,
          created_at: new Date().toISOString(),
        });

        console.log(`[holiday-sync] Created: ${holiday.localName} (${holiday.date}) [${holidayType}]`);
        result.created++;
      } catch (err) {
        const errorMsg = `Failed to insert ${holiday.localName}: ${err}`;
        console.error(`[holiday-sync] ${errorMsg}`);
        result.errors.push(errorMsg);
      }
    }

    await queries.logAudit('HOLIDAY_SYNC', 'system', undefined,
      `Synced ${year}: ${result.created} created, ${result.skipped} skipped`);

  } catch (err) {
    const errorMsg = `Failed to sync year ${year}: ${err}`;
    console.error(`[holiday-sync] ${errorMsg}`);
    result.errors.push(errorMsg);
  }

  return result;
}

/**
 * Sync holidays for current year and next year
 */
export async function syncUpcomingHolidays(): Promise<SyncResult[]> {
  const currentYear = new Date().getFullYear();
  const results: SyncResult[] = [];

  // Sync current year
  results.push(await syncHolidaysForYear(currentYear));

  // Sync next year
  results.push(await syncHolidaysForYear(currentYear + 1));

  return results;
}

/**
 * Get available years from Nager.Date API
 */
export async function getAvailableYears(): Promise<{ min: number; max: number }> {
  // Nager.Date typically supports current year +/- a few years
  const currentYear = new Date().getFullYear();
  return {
    min: currentYear - 1,
    max: currentYear + 2,
  };
}
