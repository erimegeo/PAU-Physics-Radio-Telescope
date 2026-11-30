import type { ComponentType } from "react";
import { LivePage } from "../observe/LivePage";
import { LocalPage } from "../observe/LocalPage";
import { RecordsPage } from "../records/RecordsPage";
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
  {
    title: "Observation",
    tools: [
      { id: "observe", title: "Live observation", summary: "Spectrum capture and live plot", component: LivePage },
      { id: "local", title: "Saved observations", summary: "Local recordings and upload to the server", component: LocalPage },
    ],
  },
  {
    title: "Records",
    tools: [
      {
        id: "records",
        title: "Shared records",
        summary: "Observations uploaded by the team",
        component: RecordsPage,
      },
    ],
  },
];

export const DEFAULT_TOOL_ID = "dish";

/** Account page. Not part of the menu groups; opened from the account button at the bottom left. */
export const ACCOUNT_ID = "account";

/** Page marked in the menu while a recording is running. */
export const LIVE_TOOL_ID = "observe";
