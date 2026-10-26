/**
 * Confirmed Star TSP743II sample-label settings.
 *
 * TSP743II is the 3-inch model in the TSP700II series. Numbers below are the
 * sample-label setup that satisfies both of these:
 * - TSP700II Hardware Manual, sections 10 (specs, black mark) and 11 (DIP)
 * - Star FAQ 3005 / 3008 / 3011 (label stock, black-mark detect, cut command)
 * Usable print width by paper width is from the TSP743II spec sheet
 * (80 mm class paper prints 72 mm).
 *
 * The hardware manual's general black-mark pitch is 30–300 mm. The tack-label
 * diagram is stricter: pitch 35–300 mm and label length 30–295 mm. This sample
 * uses the manual's worked example (100 mm pitch, 14 mm top, 6 mm bottom,
 * 80 mm feed print area) so it passes both.
 */

export const SOURCES = [
  "TSP700II Hardware Manual §§10–11 (TSP743II)",
  "Star FAQ 3005, 3008, 3011",
  "TSP743II spec sheet print widths",
];

export const TSP743II_SAMPLE_LABEL = {
  model: "TSP743II",
  series: "TSP700II",
  emulation: "star-line",
  dipSwitch: {
    "1-1": "ON",
    "1-4": "ON",
  },
  resolutionDpi: 203,
  dotsPerMm: 8,
  backingWidthMm: 79.5,
  backingToleranceMm: 0.5,
  printWidthMm: 72,
  rollDiameterMaxMm: 100,
  paperThicknessMm: { min: 0.065, max: 0.15 },
  blackMark: {
    side: "back",
    detect: "Valid",
    memorySwitch: "1-8",
    selfTest: "<1> 8 = Black Mark Detect : Valid",
    pcsMinimum: 0.9,
    feedLengthMm: 5,
    feedLengthToleranceMm: 1,
    widthMm: 15,
    pitchMm: 100,
    generalPitchMinMm: 30,
    tackPitchMinMm: 35,
    pitchMaxMm: 300,
  },
  labelLengthMm: 76.2,
  labelLengthMinMm: 30,
  labelLengthMaxMm: 295,
  topMarginMm: 14,
  bottomMarginMm: 6,
  cut: {
    command: "d",
    n: [2, 3],
    position: "center of black mark",
    adjust: "MSW2",
    printStartMemorySwitch: 9,
    printStart: "default",
  },
  nearEndSensor: "horizontal",
  memorySwitchA9: "OFF",
};

const PRINT_WIDTH_BY_BACKING = [
  { width: 57.5, printWidth: 52 },
  { width: 79.5, printWidth: 72 },
  { width: 82.5, printWidth: 80 },
];

export function requiredBottomMarginMm(pitchMm) {
  return 3 + pitchMm * 0.03;
}

export function confirmSampleLabelSettings(settings = TSP743II_SAMPLE_LABEL) {
  const issues = [];
  const mark = settings.blackMark ?? {};
  const reject = (code, detail) => issues.push({ code, detail });

  if (settings.model !== "TSP743II") {
    reject("model", `Expected TSP743II, got ${settings.model}`);
  }
  if (settings.emulation !== "star-line" || settings.dipSwitch?.["1-1"] !== "ON") {
    reject("emulation", "DIP 1-1 must be ON (Star Line mode). ESC/POS 180 dpi is not the sample-label setup.");
  }
  if (settings.dipSwitch?.["1-4"] !== "ON") {
    reject(
      "sensor-adjust",
      "DIP 1-4 must be ON (sensor adjustment invalid) for normal printing. OFF is only the temporary calibration mode.",
    );
  }
  if (settings.resolutionDpi !== 203 || settings.dotsPerMm !== 8) {
    reject("resolution", "TSP743II sample labels are 203 dpi (8 dots/mm).");
  }

  const backing = PRINT_WIDTH_BY_BACKING.find((row) => row.width === settings.backingWidthMm);
  if (!backing || settings.backingToleranceMm !== 0.5) {
    reject(
      "backing",
      "Backing width must be 57.5, 79.5, or 82.5 mm, each ±0.5 mm.",
    );
  } else if (settings.printWidthMm !== backing.printWidth) {
    reject(
      "print-width",
      `${settings.backingWidthMm} mm backing prints ${backing.printWidth} mm, not ${settings.printWidthMm} mm.`,
    );
  }

  if (mark.side !== "back") {
    reject("black-mark-side", "The black mark is on the back of the label. The thermal face is the print side.");
  }
  if (mark.detect !== "Valid" || mark.memorySwitch !== "1-8") {
    reject(
      "black-mark-detect",
      "Memory switch 1-8 must be Valid. Self-test must show “<1> 8 = Black Mark Detect : Valid”.",
    );
  }
  if (mark.selfTest !== "<1> 8 = Black Mark Detect : Valid") {
    reject("self-test", "Self-test line for label mode is “<1> 8 = Black Mark Detect : Valid”.");
  }
  if (!(mark.pcsMinimum >= 0.9)) {
    reject("pcs", "Black mark PCS must be at least 0.90.");
  }
  if (Math.abs(mark.feedLengthMm - 5) > mark.feedLengthToleranceMm) {
    reject("mark-length", "Black mark feed length must be 5 ± 1 mm.");
  }
  if (!(mark.widthMm >= 15)) {
    reject("mark-width", "Black mark width must be at least 15 mm.");
  }
  if (!(mark.pitchMm >= mark.tackPitchMinMm && mark.pitchMm <= mark.pitchMaxMm)) {
    reject(
      "pitch",
      `Black mark pitch must be ${mark.tackPitchMinMm}–${mark.pitchMaxMm} mm for tack labels (${mark.generalPitchMinMm}–${mark.pitchMaxMm} mm is the looser general range).`,
    );
  }
  if (
    settings.labelLengthMm < settings.labelLengthMinMm ||
    settings.labelLengthMm > settings.labelLengthMaxMm
  ) {
    reject("label-length", "Label length must be 30–295 mm.");
  }
  if (settings.labelLengthMm > mark.pitchMm - mark.feedLengthMm) {
    reject("label-vs-pitch", "Label length must fit inside the pitch after the black mark.");
  }
  if (settings.topMarginMm < 14) {
    reject(
      "top-margin",
      "Top margin must be at least 14 mm (about 13 mm from cut to print, plus at least 1 mm / 8 dots after a cut).",
    );
  }
  const bottomNeeded = requiredBottomMarginMm(mark.pitchMm);
  if (settings.bottomMarginMm + 1e-9 < bottomNeeded) {
    reject(
      "bottom-margin",
      `Bottom margin must be at least 3 mm + pitch × 3% (${bottomNeeded.toFixed(2)} mm at this pitch).`,
    );
  }
  const feedPrint = mark.pitchMm - settings.topMarginMm - settings.bottomMarginMm;
  if (feedPrint <= 0) {
    reject("print-area", "Pitch is shorter than the required top and bottom margins.");
  }

  const thickness = settings.paperThicknessMm ?? {};
  if (thickness.min !== 0.065 || thickness.max !== 0.15) {
    reject("thickness", "Paper thickness for the auto cutter is 0.065–0.15 mm.");
  }
  if (settings.rollDiameterMaxMm > 100) {
    reject("roll", "Roll diameter must be 100 mm or less.");
  }

  const cut = settings.cut ?? {};
  const cutN = Array.isArray(cut.n) ? cut.n : [];
  if (cut.command !== "d" || !cutN.includes(2) || !cutN.includes(3)) {
    reject(
      "cut",
      "With memory switch 1-8 on, cut with command d and n = 2 or n = 3. That feeds to the center of the black mark, then cuts.",
    );
  }
  if (cut.position !== "center of black mark" || cut.adjust !== "MSW2") {
    reject("cut-position", "Default cut is the center of the black mark. Move it with memory switch 2.");
  }
  if (cut.printStartMemorySwitch !== 9 || cut.printStart !== "default") {
    reject(
      "print-start",
      "Sample labels keep memory switch 9 (print starting position) at the default. That is the position section 10-7 measures from.",
    );
  }
  if (settings.nearEndSensor !== "horizontal" || settings.memorySwitchA9 !== "OFF") {
    reject(
      "near-end",
      "A countertop sample-label printer keeps the near-end sensor horizontal (memory switch A-9 OFF). Turn A-9 ON only for a vertical mount.",
    );
  }

  return {
    ok: issues.length === 0,
    model: settings.model,
    issues,
    sources: SOURCES,
    feedPrintMm: Number.isFinite(feedPrint) ? roundMm(feedPrint) : null,
    bottomMarginRequiredMm: Number.isFinite(mark.pitchMm) ? roundMm(bottomNeeded) : null,
  };
}

function roundMm(value) {
  return Math.round(value * 100) / 100;
}
