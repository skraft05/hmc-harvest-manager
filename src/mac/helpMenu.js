/**
 * Mac menu bar. Help → Updates stays in this menu and checks GitHub Releases.
 * Pass the template to Electron's Menu.buildFromTemplate on darwin.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkForUpdates } from "../updates/githubReleases.js";

export function readAppVersion() {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, "../../package.json"), "utf8"));
  return pkg.version;
}

export function buildMacApplicationMenu({ appName = "HMC Harvest Manager", onUpdates } = {}) {
  if (typeof onUpdates !== "function") {
    throw new Error("Help → Updates needs an onUpdates handler");
  }
  return [
    {
      label: appName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
    {
      label: "Help",
      submenu: [
        {
          label: "Updates",
          click: onUpdates,
        },
      ],
    },
  ];
}

export function findHelpUpdatesItem(template) {
  const help = template.find((item) => item.label === "Help");
  return help?.submenu?.find((item) => item.label === "Updates") ?? null;
}

export async function runHelpUpdates({
  currentVersion = readAppVersion(),
  fetchImpl,
  owner,
  repo,
} = {}) {
  const result = await checkForUpdates({
    currentVersion,
    fetchImpl,
    owner,
    repo,
  });
  return {
    ...result,
    menuPath: ["Help", "Updates"],
  };
}
