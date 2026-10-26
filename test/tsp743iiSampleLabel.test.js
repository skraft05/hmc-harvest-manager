import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  TSP743II_SAMPLE_LABEL,
  confirmSampleLabelSettings,
  requiredBottomMarginMm,
} from "../src/printer/tsp743iiSampleLabel.js";

describe("TSP743II sample label", () => {
  it("confirms the manual's sample geometry", () => {
    const result = confirmSampleLabelSettings();
    assert.equal(result.ok, true, JSON.stringify(result.issues));
    assert.equal(result.model, "TSP743II");
    assert.equal(result.feedPrintMm, 80);
    assert.equal(result.bottomMarginRequiredMm, 6);
    assert.equal(requiredBottomMarginMm(100), 6);
    assert.equal(TSP743II_SAMPLE_LABEL.blackMark.detect, "Valid");
    assert.equal(TSP743II_SAMPLE_LABEL.blackMark.selfTest, "<1> 8 = Black Mark Detect : Valid");
    assert.equal(TSP743II_SAMPLE_LABEL.resolutionDpi, 203);
    assert.equal(TSP743II_SAMPLE_LABEL.printWidthMm, 72);
    assert.deepEqual(TSP743II_SAMPLE_LABEL.cut.n, [2, 3]);
  });

  it("rejects receipt mode, a short top margin, and 180 dpi", () => {
    const receipt = structuredClone(TSP743II_SAMPLE_LABEL);
    receipt.blackMark.detect = "Invalid";
    receipt.resolutionDpi = 180;
    receipt.topMarginMm = 3;
    receipt.dipSwitch["1-1"] = "OFF";
    receipt.emulation = "esc-pos";

    const result = confirmSampleLabelSettings(receipt);
    assert.equal(result.ok, false);
    const codes = result.issues.map((issue) => issue.code);
    assert.ok(codes.includes("black-mark-detect"));
    assert.ok(codes.includes("resolution"));
    assert.ok(codes.includes("top-margin"));
    assert.ok(codes.includes("emulation"));
  });

  it("rejects a pitch that only meets the looser 30 mm general minimum", () => {
    const tight = structuredClone(TSP743II_SAMPLE_LABEL);
    tight.blackMark.pitchMm = 30;
    tight.labelLengthMm = 24;
    const result = confirmSampleLabelSettings(tight);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "pitch" || issue.code === "label-length"));
  });

  it("rejects an 82.5 mm backing that still claims the 72 mm print width", () => {
    const wide = structuredClone(TSP743II_SAMPLE_LABEL);
    wide.backingWidthMm = 82.5;
    const result = confirmSampleLabelSettings(wide);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "print-width"));
  });
});
