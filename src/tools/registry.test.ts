import { describe, expect, it } from "vitest";
import { TOOL_GROUPS } from "./registry";

const tools = TOOL_GROUPS.flatMap((g) => g.tools);
const SOON = ["Data packs", "Mount control", "Data processing", "Continuum", "RFI survey", "Pulsar", "Sky planner", "Feed (cantenna)", "Noise budget"];

describe("tool registry", () => {
  it("has unique tool ids", () => {
    const ids = tools.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("leaves exactly the Soon tools without a component", () => {
    expect(tools.filter((t) => !t.component).map((t) => t.title).sort()).toEqual([...SOON].sort());
  });

  it("keeps the stable ids and groups", () => {
    expect(TOOL_GROUPS.map((g) => g.title)).toEqual(["Overview", "Observation", "Analysis", "Planning", "Antenna design"]);
    for (const id of ["dashboard", "observe", "processing", "dish", "feed", "noise"]) {
      expect(tools.some((t) => t.id === id)).toBe(true);
    }
  });
});
