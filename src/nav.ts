/** Navigation between pages: used when one page wants to open another. */

import { createContext, useContext } from "react";

export const NavContext = createContext<(toolId: string) => void>(() => undefined);

export function useNav(): (toolId: string) => void {
  return useContext(NavContext);
}
