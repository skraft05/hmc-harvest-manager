import {
  TSP743II_SAMPLE_LABEL,
  confirmSampleLabelSettings,
} from "../src/printer/tsp743iiSampleLabel.js";

const result = confirmSampleLabelSettings();
console.log(
  JSON.stringify(
    {
      settings: TSP743II_SAMPLE_LABEL,
      confirmation: result,
    },
    null,
    2,
  ),
);
if (!result.ok) process.exitCode = 1;
