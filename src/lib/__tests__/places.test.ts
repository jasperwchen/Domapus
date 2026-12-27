import { expect, it } from "vitest";
import { snapshotStore } from "@/test/packed-snapshot";
import { findPlaces } from "../places";

const store = snapshotStore();
const names = (query: string, limit = 8) => findPlaces(store, query, limit).map(p => `${p.name} ${p.kind}`);

it.each([
  ["hoboken", ["Hoboken, NJ city"]],
  ["Hoboken, New Jersey", ["Hoboken, NJ city"]],
  ["mt laurel", ["Mount Laurel, NJ city"]],
  ["ft myers fl", ["Fort Myers, FL city"]],
  ["saint louis", ["St. Louis, MN county"]],
  ["anasco", ["Anasco, PR city", "Añasco, PR county"]],
  ["oregon", ["Oregon state"]],
  ["west virginia", ["West Virginia state"]],
  ["oboken", []],
  [" , ", []],
])("finds %s", (query, expected) => {
  expect(names(query)).toEqual(expected);
});

it("puts whole names first, then names that start with the text, and stops at the limit", () => {
  expect(names("washington")).toEqual([
    "Washington, VT city", "Washington, VT county", "Washington, TN county",
  ]);
  expect(names("nj", 2)).toEqual(["New Jersey state", "Hoboken, NJ city"]);
  expect(findPlaces(store, "orange", 1)[0].zips).toEqual(["05086", "05675"]);
});
