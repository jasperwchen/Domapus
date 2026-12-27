import { buildMetroIndex } from "./metros";
import { STATE_NAMES } from "./states";
import type { ZipTable } from "./zip-table";

export type PlaceKind = "state" | "metro" | "city" | "county";
export interface Place {
  kind: PlaceKind;
  name: string;
  zips: readonly string[];
  /** The name as it is matched: see `fold`. */
  text: string;
}

const SHORT: Record<string, string> = { saint: "st", sainte: "ste", fort: "ft", mount: "mt" };

/** Lowercase, without accents or punctuation, so "St. Louis", "Saint Louis" and "st louis" agree. */
function fold(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f.,'’]/g, "").toLowerCase()
    .replace(/[\s-]+/g, " ").trim()
    .replace(/\b(sainte?|fort|mount)\b/g, word => SHORT[word]);
}

const STATES = Object.entries(STATE_NAMES)
  .map(([code, name]) => ({ code: code.toLowerCase(), name: fold(name) }))
  .sort((a, b) => b.name.length - a.name.length);

/** "decatur georgia" finds "Decatur, GA". A state's own name is left alone. */
function shortenState(query: string): string {
  if (STATES.some(s => s.name === query)) return query;
  const state = STATES.find(s => query.endsWith(` ${s.name}`));
  return state ? query.slice(0, -state.name.length) + state.code : query;
}

const built = new WeakMap<ZipTable, Place[]>();

/** Every state, metro, city and county with ZIPs. Built on the first text search, not at load. */
function placesOf(store: ZipTable): Place[] {
  const known = built.get(store);
  if (known) return known;
  const states = new Map<string, string[]>();
  const cities = new Map<string, string[]>();
  const counties = new Map<string, string[]>();
  const add = (groups: Map<string, string[]>, name: string, zip: string) => {
    const zips = groups.get(name);
    if (zips) zips.push(zip);
    else groups.set(name, [zip]);
  };
  for (let row = 0; row < store.n; row++) {
    const state = store.stringAt("st", row);
    if (!state) continue;
    const city = store.stringAt("ci", row);
    const county = store.stringAt("co", row);
    const zip = store.zips[row];
    add(states, STATE_NAMES[state] ?? state, zip);
    if (city) add(cities, `${city}, ${state}`, zip);
    if (county) add(counties, `${county}, ${state}`, zip);
  }
  const metros = buildMetroIndex(store);
  const list = (kind: PlaceKind, groups: Iterable<[string, readonly string[]]>) =>
    [...groups].map(([name, zips]) => ({ kind, name, zips, text: fold(name) }));
  // The order here settles ties: states, metros by homes sold, then the places with the most ZIPs.
  const places = [
    ...list("state", states),
    ...list("metro", metros.names.map(name => [name, metros.zipsOf.get(name)!])),
    ...[...list("city", cities), ...list("county", counties)].sort((a, b) => b.zips.length - a.zips.length),
  ];
  built.set(store, places);
  return places;
}

/** Places with a word starting with the text: names that start with it first, then whole names. */
export function findPlaces(store: ZipTable, query: string, limit: number): Place[] {
  const typed = fold(query);
  if (!typed) return [];
  const q = shortenState(typed);
  const code = STATE_NAMES[typed.toUpperCase()];
  return placesOf(store).flatMap(place => {
    const { text } = place;
    if (text === q || text.replace(/ \w\w$/, "") === q || (place.kind === "state" && place.name === code)) {
      return [{ place, rank: 0 }];
    }
    if (text.startsWith(q)) return [{ place, rank: 1 }];
    return text.includes(` ${q}`) ? [{ place, rank: 2 }] : [];
  }).sort((a, b) => a.rank - b.rank).slice(0, limit).map(hit => hit.place);
}
