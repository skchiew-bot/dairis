import { describe, expect, it } from "vitest";
import { EMPTY_ASSIST } from "@dairis/contracts";
import { assistTiles } from "./assistView";

describe("Airis Help Offers (5.8)", () => {
  it("says nothing was offered when the API counted no offers", () => {
    expect(assistTiles(EMPTY_ASSIST)).toBeNull();
  });
  it("shows the API's counts, each response as a share of the offers", () => {
    const t = assistTiles({ offered: 4, opened: 3, used: 2, dismissed: 1 })!;
    expect(t.map((x) => [x.label, x.value, x.note])).toEqual([
      ["Offered", "4", "When a struggle level rose"],
      ["Opened", "3", "75% of offers"],
      ["Used", "2", "50% of offers"],
      ["Dismissed", "1", "25% of offers"],
    ]);
  });
});
