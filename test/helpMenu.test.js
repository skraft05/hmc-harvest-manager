import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildMacApplicationMenu,
  findHelpUpdatesItem,
  readAppVersion,
  runHelpUpdates,
} from "../src/mac/helpMenu.js";

describe("Mac Help → Updates", () => {
  it("keeps Updates under Help and runs the GitHub Releases check", async () => {
    let clicks = 0;
    const template = buildMacApplicationMenu({
      onUpdates: () => {
        clicks += 1;
      },
    });
    const item = findHelpUpdatesItem(template);
    assert.ok(item, "Help → Updates is missing from the Mac menu");
    assert.equal(item.label, "Updates");
    assert.equal(
      template.find((entry) => entry.label === "Help").submenu.some((entry) => entry.label === "Updates"),
      true,
    );
    item.click();
    assert.equal(clicks, 1);

    const result = await runHelpUpdates({
      currentVersion: readAppVersion(),
      fetchImpl: async (url) => {
        assert.equal(url.includes("filebin.net"), false);
        assert.match(url, /api\.github\.com\/repos\/skraft05\/hmc-harvest-manager\/releases/);
        return {
          ok: true,
          status: 200,
          json: async () => [],
        };
      },
    });
    assert.deepEqual(result.menuPath, ["Help", "Updates"]);
    assert.equal(result.feed, "github-releases");
    assert.equal(result.status, "no-releases");
  });

  it("refuses to build the Mac menu without an Updates handler", () => {
    assert.throws(() => buildMacApplicationMenu(), /Help → Updates/);
  });
});
