import type { ComponentType } from "react";
import { DashboardPage } from "../dashboard/DashboardPage";
import { LivePage } from "../observe/LivePage";
import { DishTool } from "./dish/DishTool";

export type ToolEntry = {
  id: string;
  title: string;
  summary: string;
  /** Tools without a component are listed in the menu as "coming soon". */
  component?: ComponentType;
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
    ],
  },
  {
    title: "Observation",
    tools: [
      { id: "observe", title: "Live observation", summary: "Spectrum capture and live plot", component: LivePage },
      { id: "processing", title: "Data processing", summary: "Calibration and analysis of recorded observations" },
    ],
  },
  {
    title: "Antenna design",
    tools: [
      {
        id: "dish",
        title: "Dish geometry",
        summary: "Focus, rib profile and cutting table",
        component: DishTool,
      },
      { id: "feed", title: "Feed (cantenna)", summary: "Probe position and length from the can diameter" },
      { id: "noise", title: "Noise budget", summary: "Contribution of the LNA, cable and SDR to the system noise" },
    ],
  },
];

export const DEFAULT_TOOL_ID = "dashboard";

/** Account page. Not part of the menu groups; opened from the account button at the bottom left. */
export const ACCOUNT_ID = "account";

/** Page marked in the menu while a recording is running. */
export const LIVE_TOOL_ID = "observe";
