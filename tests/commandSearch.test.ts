import assert from "node:assert/strict";
import { test } from "node:test";
import { searchScore, type Searchable } from "../client/src/lib/commandSearch";

const items: Searchable[] = [
  { label: "Backups", keywords: "restore recovery schedules" },
  { label: "public TCP", aliases: ["shop public TCP"], keywords: "acme/shop main" },
  { label: "shop", aliases: ["acme/shop"], boost: 5 },
  { label: "Deploy shop", keywords: "acme/shop" },
  { label: "Logs of shop", keywords: "acme/shop" },
  { label: "shop-admin", boost: 5 },
  { label: "Domains", keywords: "nginx hostnames" },
];
const find = (query: string) => items.map((item) => ({ label: item.label, score: searchScore(item, query) }))
  .filter((hit): hit is { label: string; score: number } => hit.score !== null).sort((a, b) => b.score - a.score).map(({ label }) => label);

test("letters scattered through other text do not match", () => {
  assert.deepEqual(find("backup"), ["Backups"]);
  assert.deepEqual(find("zzz"), []);
});

test("an exact name wins over names that only contain it", () => {
  assert.equal(find("shop")[0], "shop");
  assert.equal(find("SHOP")[0], "shop");
});

test("words can be typed in any order and shortened", () => {
  assert.equal(find("shop logs")[0], "Logs of shop");
  assert.equal(find("dep sho")[0], "Deploy shop");
  assert.deepEqual(find("deploy nothing"), []);
});

test("keywords find an item below things named that way", () => {
  assert.deepEqual(find("nginx"), ["Domains"]);
  assert.equal(find("restore")[0], "Backups");
});
