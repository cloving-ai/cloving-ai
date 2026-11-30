import { test } from "node:test";
import {
  selectionFacts,
  selectionTitle,
  selections,
} from "./pi-setup-facts-fixture.ts";

for (const selection of selections.filter((item) => item.native === "no"))
  await test(selectionTitle(selection), () => selectionFacts(selection));
