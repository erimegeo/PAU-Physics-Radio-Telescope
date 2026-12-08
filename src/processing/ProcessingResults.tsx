/** Results of the shown run: tangent point, direction, noise, flagging, calibration, data pack, warnings. */

import { Readout } from "../components/Readout";
import type { Run } from "./plotData";
import { resultRows } from "./results";

export function ProcessingResults({ run }: { run: Run }) {
  const { result, warnings } = run.response;
  return (
    <>
      <Readout rows={resultRows(run)} />
      {result.tangentNote && <p className="field-hint">{result.tangentNote}</p>}
      {warnings.map((warning) => (
        <p className="inspector-note" key={warning}>
          {warning}
        </p>
      ))}
    </>
  );
}
