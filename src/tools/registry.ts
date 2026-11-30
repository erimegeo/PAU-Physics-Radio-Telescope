import type { ComponentType } from "react";
import { LivePage } from "../observe/LivePage";
import { LocalPage } from "../observe/LocalPage";
import { RecordsPage } from "../records/RecordsPage";
import { DishTool } from "./dish/DishTool";

export type ToolEntry = {
  id: string;
  title: string;
  summary: string;
  /** A tool without a component appears in the menu as "coming soon". */
  component?: ComponentType;
};

export type ToolGroup = { title: string; tools: ToolEntry[] };

/** The left menu is built from this list. Adding a line here is enough to add a new tool. */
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

/** The account page is not in the menu groups; it opens from the account button at the bottom left. */
export const ACCOUNT_ID = "account";

/** Page that the menu marks while a recording is running. */
export const LIVE_TOOL_ID = "observe";
