import type { ComponentType } from "react";
import { DashboardPage } from "../dashboard/DashboardPage";
import { LivePage } from "../observe/LivePage";
import { PacksPage } from "../packs/PacksPage";
import { ProcessingPage } from "../processing/ProcessingPage";
import { DishPage } from "./dish/DishPage";

export type ToolEntry = {
  id: string;
  title: string;
  summary: string;
  /** Tools without a component are listed in the menu as "coming soon". */
  component?: ComponentType;
  /** "workspace" pages fill the main area (no padding, no page scroll) and lay themselves out. */
  layout?: "workspace";
};

export type ToolGroup = { title: string; tools: ToolEntry[] };

/** Menu groups and tools; the side menu is generated from this list. */
export const TOOL_GROUPS: ToolGroup[] = [
  {
    title: "Overview",
    tools: [
      {
        id: "dashboard",
        title: "Dashboard",
        summary: "Observations on this computer and on the server, and the team",
        component: DashboardPage,
      },
      { id: "packs", title: "Data packs", summary: "Reference data such as the HI sky model", component: PacksPage },
    ],
  },
  {
    title: "Observation",
    tools: [
      { id: "observe", title: "Live observation", summary: "Spectrum capture and live plot", component: LivePage, layout: "workspace" },
      { id: "mount", title: "Mount control", summary: "Point the dish from the app" },
    ],
  },
  {
    title: "Analysis",
    tools: [
      {
        id: "processing",
        title: "Data processing",
        summary: "Calibration and analysis of recorded observations",
        component: ProcessingPage,
        layout: "workspace",
      },
      { id: "continuum", title: "Continuum", summary: "Broadband source flux from drift scans" },
      { id: "rfi", title: "RFI survey", summary: "Map interference across the band and over time" },
      { id: "pulsar", title: "Pulsar", summary: "Fold and time pulsar observations" },
    ],
  },
  {
    title: "Planning",
    tools: [{ id: "planner", title: "Sky planner", summary: "Plan what to observe and when it is visible" }],
  },
  {
    title: "Antenna design",
    tools: [
      { id: "dish", title: "Dish", summary: "Your dish: size, efficiencies and beam", component: DishPage },
      { id: "feed", title: "Feed (cantenna)", summary: "Probe position and length from the can diameter" },
      { id: "noise", title: "Noise budget", summary: "Contribution of the LNA, cable and SDR to the system noise" },
    ],
  },
];

export const DEFAULT_TOOL_ID = "dashboard";

/** Account page. Not part of the menu groups; opened from the account button at the bottom left. */
export const ACCOUNT_ID = "account";

/** Dish calculator (focus, rib profile, cutting table). Not part of the menu groups; opened from the Dish page. */
export const DISH_CALCULATOR_ID = "dish-calculator";

/** Page marked in the menu while a recording is running. */
export const LIVE_TOOL_ID = "observe";

/** Data packs page; the sidebar "Data update" notice opens it. */
export const PACKS_ID = "packs";
