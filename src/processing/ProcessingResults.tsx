/** Results of the shown run: tangent point, direction, noise, flagging, calibration, data pack, warnings. */

import type { ReactNode } from "react";
import { HelpTip } from "../components/HelpTip";
import { Readout } from "../components/Readout";
import type { Run } from "./plotData";
import { resultRows } from "./results";

const SOURCE = "McClure-Griffiths and Dickey 2007, ApJ 671, 427";

/** Explanations shown beside the values of these rows. */
const TIPS: Record<string, ReactNode> = {
  "Terminal velocity v_t": (
    <HelpTip label="About the terminal velocity">
      <p>
        v_t is found by fitting the upper edge of the profile with three error-function steps centred on v_t, of fixed widths 6.3, 12.3 and
        25.9 km/s (cold, warm and fast gas) and heights of zero or more: T(v) = Σ a_i · erfc((v − v_t)/Δv_i).
      </p>
      <p>The fit uses the unsmoothed T_B from 40 km/s below to 30 km/s above the threshold crossing and tries v_t in steps of 0.05 km/s.</p>
      <p>Method: {SOURCE}, Eq. 4.</p>
    </HelpTip>
  ),
  "Threshold crossing (for comparison)": (
    <HelpTip label="About the threshold crossing">
      <p>The largest velocity where T_B, smoothed to the width under Tangent point, still exceeds the threshold (3σ, at least 1 K).</p>
      <p>
        Methods based on a brightness threshold over-estimate the terminal velocity ({SOURCE}); with the 3.7° beam of a 4 m dish the difference is
        about 20 km/s on the HI4PI sky. It is shown for comparison and places the window of the fit.
      </p>
    </HelpTip>
  ),
};

export function ProcessingResults({ run }: { run: Run }) {
  const { result, warnings } = run.response;
  const rows = resultRows(run).map(([label, value]): [string, ReactNode] => [
    label,
    TIPS[label] ? (
      <>
        {value}
        {TIPS[label]}
      </>
    ) : (
      value
    ),
  ]);
  return (
    <>
      <Readout rows={rows} />
      {result.tangentNote && <p className="field-hint">{result.tangentNote}</p>}
      {warnings.map((warning) => (
        <p className="inspector-note" key={warning}>
          {warning}
        </p>
      ))}
    </>
  );
}
