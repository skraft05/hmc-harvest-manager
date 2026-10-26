import { readAppVersion, runHelpUpdates } from "../src/mac/helpMenu.js";
import { RETIRED_FILEBIN_FEED } from "../src/updates/githubReleases.js";

const result = await runHelpUpdates({ currentVersion: readAppVersion() });
console.log(
  JSON.stringify(
    {
      retiredFilebinFeed: RETIRED_FILEBIN_FEED,
      ...result,
      menuPath: result.menuPath.join(" → "),
    },
    null,
    2,
  ),
);
if (result.status === "unreachable" || result.status === "feed-error") {
  process.exitCode = 1;
}
