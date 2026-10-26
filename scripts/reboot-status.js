/**
 * Status the reboot package shows when the Mac app opens.
 * Prints one JSON object: update check, download URL, and printer confirmation.
 */
import { readAppVersion, runHelpUpdates } from "../src/mac/helpMenu.js";
import {
  TSP743II_SAMPLE_LABEL,
  confirmSampleLabelSettings,
} from "../src/printer/tsp743iiSampleLabel.js";
import { RETIRED_FILEBIN_FEED } from "../src/updates/githubReleases.js";

const updates = await runHelpUpdates({ currentVersion: readAppVersion() });
const printer = confirmSampleLabelSettings();
const settings = TSP743II_SAMPLE_LABEL;

const summary = [
  `HMC Harvest Manager ${updates.currentVersion}`,
  "",
  "Help → Updates",
  updates.message,
  updates.downloadUrl ? `Download: ${updates.downloadUrl}` : "",
  "Feed: GitHub Releases for skraft05/hmc-harvest-manager",
  `Not used: ${RETIRED_FILEBIN_FEED}`,
  "",
  printer.ok
    ? "Star TSP743II sample label: confirmed"
    : `Star TSP743II sample label: ${printer.issues.map((issue) => issue.code).join(", ")}`,
  "Star Line, DIP 1-1 ON, 203 dpi, memory switch 1-8 Valid",
  "Backing 79.5 mm, print width 72 mm, pitch 100 mm",
  "Top margin 14 mm, bottom margin 6 mm, cut command d with n = 2 or 3",
  `Near-end ${settings.nearEndSensor}, memory switch A-9 ${settings.memorySwitchA9}`,
]
  .filter((line) => line !== "")
  .join("\n");

console.log(
  JSON.stringify({
    summary,
    version: updates.currentVersion,
    status: updates.status,
    updateAvailable: updates.updateAvailable,
    downloadUrl: updates.downloadUrl,
    downloadName: updates.downloadName,
    releaseUrl: updates.releaseUrl ?? null,
    feedUrl: updates.feedUrl,
    retiredFilebinFeed: RETIRED_FILEBIN_FEED,
    printerOk: printer.ok,
    printerIssues: printer.issues,
  }),
);
