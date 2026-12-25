/**
 * Where the live model may be used. This project uses Gemini's free tier, and Google's terms
 * (https://ai.google.dev/gemini-api/terms, read 2026-12-24) limit it twice: an app may be offered only in Google's
 * available regions, and people in the EEA, Switzerland and the UK need a paid plan. An unknown country counts as not allowed.
 */
const codes = (s: string): ReadonlySet<string> => new Set(s.trim().split(/\s+/));

/** EEA, Switzerland and the UK, with territories that are part of the EU or close enough to be treated the same. */
const PAID_ONLY = codes(`
  AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE
  IS LI NO CH GB
  AX GF GP MF MQ RE YT GG GI IM JE SJ
`);

/** Google's available regions (https://ai.google.dev/gemini-api/docs/available-regions, read 2026-12-24), minus the list above. */
const LIVE = codes(`
  AD AE AG AI AL AM AO AQ AR AS AU AW AZ BA BB BD BF BH BI BJ BL BM BN BO BQ BR BS BT BW BZ CA CC CD CF CG CI CK CL CM
  CO CR CV CW CX DJ DM DO DZ EC EG EH ER ET FJ FK FM FO GA GD GE GH GL GM GN GQ GS GT GU GW GY HM HN HT ID IL IN IO
  IQ JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LK LR LS LY MA MC MD ME MG MH MK ML MN MP MR MS MU MV MW MX MY
  MZ NA NC NE NF NG NI NP NR NU NZ OM PA PE PG PH PK PM PN PR PS PW PY QA RS RW SA SB SC SD SG SH SL SM SN SO SR SS
  ST SV SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE ZA ZM ZW
`);

export type RegionReason = 'allowed' | 'paid_only' | 'unavailable' | 'unknown';

export function regionVerdict(country: string | null | undefined): RegionReason {
  const c = country?.trim().toUpperCase() ?? '';
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX') return 'unknown';
  if (PAID_ONLY.has(c)) return 'paid_only';
  return LIVE.has(c) ? 'allowed' : 'unavailable';
}

export const REGION_NOTICE: Record<Exclude<RegionReason, 'allowed'>, string> = {
  paid_only: 'Live AI is off in your region: Google’s free AI plan can’t serve the EEA, UK or Switzerland.',
  unavailable: 'Live AI is off in your region: Google’s AI service isn’t offered there.',
  unknown: 'Live AI is off: your country is unknown, and Google’s free AI plan isn’t allowed everywhere.',
};
