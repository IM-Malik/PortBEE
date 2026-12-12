import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { FavoritePort } from "./types";

const addSchema = z.object({
  switchIp: z.string().trim().min(1).max(120),
  switchName: z.string().trim().max(120),
  port: z.string().trim().min(1).max(40),
  label: z.string().trim().max(80).optional(),
  note: z.string().trim().max(300).optional(),
  mac: z.string().trim().max(40).optional(),
});

const updateSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().trim().max(80),
  note: z.string().trim().max(300),
});

const removeSchema = z.object({ id: z.string().min(1).max(60) });

export const listFavorites = createServerFn({ method: "GET" }).handler(
  async (): Promise<FavoritePort[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("favorites", "view");
    const { loadFavorites } = await import("./store.server");
    return loadFavorites();
  },
);

export const addFavoritePort = createServerFn({ method: "POST" })
  .validator(addSchema)
  .handler(async ({ data }): Promise<{ favorites: FavoritePort[]; added: boolean }> => {
    const { requireArea } = await import("../gate/session.server");
    const user = await requireArea("favorites", "manage");
    const { addOne } = await import("./store.server");
    const result = await addOne(data, user);
    if (result.added) {
      const { audit } = await import("../audit/log.server");
      await audit(
        "favorite.add",
        `${data.switchName || data.switchIp} ${data.port}${data.label ? ` · ${data.label}` : ""}`,
      );
    }
    return { favorites: result.list, added: result.added };
  });

export const updateFavoritePort = createServerFn({ method: "POST" })
  .validator(updateSchema)
  .handler(async ({ data }): Promise<FavoritePort[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("favorites", "manage");
    const { updateOne } = await import("./store.server");
    const list = await updateOne(data.id, { label: data.label, note: data.note });
    const row = list.find((item) => item.id === data.id);
    const { audit } = await import("../audit/log.server");
    await audit(
      "favorite.edit",
      row ? `${row.switchName || row.switchIp} ${row.port} · ${data.label}` : data.label,
    );
    return list;
  });

export const removeFavoritePort = createServerFn({ method: "POST" })
  .validator(removeSchema)
  .handler(async ({ data }): Promise<FavoritePort[]> => {
    const { requireArea } = await import("../gate/session.server");
    await requireArea("favorites", "manage");
    const { loadFavorites, removeOne } = await import("./store.server");
    const row = (await loadFavorites()).find((item) => item.id === data.id);
    const list = await removeOne(data.id);
    const { audit } = await import("../audit/log.server");
    if (row)
      await audit(
        "favorite.remove",
        `${row.switchName || row.switchIp} ${row.port}${row.label ? ` · ${row.label}` : ""}`,
      );
    return list;
  });
