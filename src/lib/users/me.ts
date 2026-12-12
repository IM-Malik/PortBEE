import { createContext, useContext } from "react";
import {
  ADMIN_PERMISSIONS,
  allows,
  type AreaId,
  type Level,
  type Permissions,
} from "./permissions";
import type { Role } from "./types";

type Me = { username: string; role: Role; roleName: string; permissions: Permissions };

const MeContext = createContext<Me>({
  username: "",
  role: "admin",
  roleName: "Admin",
  permissions: ADMIN_PERMISSIONS,
});

/** Set once at the top of the app from the sign-in check. */
export const MeProvider = MeContext.Provider;

export function useMe(): Me {
  return useContext(MeContext);
}

/** True when the signed-in role reaches `level` in `area`. The server checks again either way. */
export function useCan(area: AreaId, level: Level): boolean {
  return allows(useMe().permissions, area, level);
}
