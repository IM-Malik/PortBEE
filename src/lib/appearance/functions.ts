import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { THEME_IDS } from "./types";
import type { Appearance } from "./store.server";

export const getAppearance = createServerFn({ method: "GET" }).handler(
  async (): Promise<Appearance> => {
    const { requireUser } = await import("../gate/session.server");
    const me = await requireUser();
    const { appearanceFor } = await import("./store.server");
    return appearanceFor(me);
  },
);

/** Anyone, read-only accounts included, can pick their own theme (null: back to Honey). */
export const setMyTheme = createServerFn({ method: "POST" })
  .validator(z.object({ theme: z.enum(THEME_IDS).nullable() }))
  .handler(async ({ data }): Promise<Appearance> => {
    const { requireUser } = await import("../gate/session.server");
    const me = await requireUser();
    const { setUserTheme } = await import("./store.server");
    return setUserTheme(me, data.theme);
  });
