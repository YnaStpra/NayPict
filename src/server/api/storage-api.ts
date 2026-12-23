import { Hono, Context } from "hono";
import { type Storage, type StorageInto } from "@/server/entity/storage";
import {
  type StorageDeleteBo,
  type StorageSetTopBo,
  type StorageToggleStatusBo,
} from "@/server/entity/bo/storage";
import result from "@/server/model/result";
import { getUserId } from "@/server/security/context";
import { getClientIp } from "@/server/lib/ip";
import { logSecurityAudit } from "@/server/lib/audit";
import { storageService } from "@/server/service/storage-service";
import { sudoService } from "@/server/service/sudo-service";
import type { HonoEnv } from "../hono/type";
import {
  parseValidatedJson,
  storageAddRequestSchema,
  storageIdRequestSchema,
  storageSetRequestSchema,
} from "@/server/lib/request-validation";

// This module registers storage configuration related interfaces.

export function registerStorageApi(app: Hono<HonoEnv>) {
  // Query all normal storage configuration options (edge cached for 5 minutes).
  const handleStorageSelect = async (c: Context) => {
    c.header(
      "Cache-Control",
      "public, max-age=60, s-maxage=300, stale-while-revalidate=86400",
    );
    c.header(
      "CDN-Cache-Control",
      "public, s-maxage=300, stale-while-revalidate=86400",
    );
    const data = await storageService.select();
    return c.json(result.ok(data));
  };

  app.get("/storage/select", handleStorageSelect);
  app.post("/storage/select", handleStorageSelect);

  // Query the list of all storage configurations.
  app.post("/storage/list", async (c: Context) => {
    const data = await storageService.list();
    return c.json(result.ok(data));
  });

  // Add the current user's storage configuration (Guarded by Administrative Sudo Mode).
  app.post("/storage/add", async (c: Context) => {
    const userId = getUserId();
    await sudoService.requireSudo(userId);
    const body = (await parseValidatedJson(
      c,
      storageAddRequestSchema,
    )) as StorageInto;
    await storageService.add(body, userId);
    logSecurityAudit({
      action: "STORAGE_ADD",
      userId,
      clientIp: getClientIp(c),
      details: { name: body.name, type: body.type },
    });
    return c.json(result.ok());
  });

  // Modify the storage configuration of the current user (Guarded by Administrative Sudo Mode).
  app.post("/storage/set", async (c: Context) => {
    await sudoService.requireSudo(getUserId());
    const body = (await parseValidatedJson(
      c,
      storageSetRequestSchema,
    )) as Storage;
    await storageService.set(body);
    logSecurityAudit({
      action: "STORAGE_SET",
      userId: getUserId(),
      clientIp: getClientIp(c),
      targetId: body.storageId,
      details: { name: body.name, type: body.type },
    });
    return c.json(result.ok());
  });

  // Pin the specified storage configuration to the top, Does not return business data.
  app.post("/storage/setTop", async (c: Context) => {
    const body = (await parseValidatedJson(
      c,
      storageIdRequestSchema,
    )) as StorageSetTopBo;
    await storageService.setTop(body);
    return c.json(result.ok());
  });

  // Toggles the enabled state of a specified storage configuration (Guarded by Administrative Sudo Mode).
  app.post("/storage/toggleStatus", async (c: Context) => {
    await sudoService.requireSudo(getUserId());
    const body = (await parseValidatedJson(
      c,
      storageIdRequestSchema,
    )) as StorageToggleStatusBo;
    await storageService.toggleStatus(body);
    logSecurityAudit({
      action: "STORAGE_TOGGLE_STATUS",
      userId: getUserId(),
      clientIp: getClientIp(c),
      targetId: body.storageId,
    });
    return c.json(result.ok());
  });

  // Delete the specified storage configuration of the current user (Guarded by Administrative Sudo Mode).
  app.post("/storage/delete", async (c: Context) => {
    await sudoService.requireSudo(getUserId());
    const body = (await parseValidatedJson(
      c,
      storageIdRequestSchema,
    )) as StorageDeleteBo;
    await storageService.delete(body.storageId);
    logSecurityAudit({
      action: "STORAGE_DELETE",
      userId: getUserId(),
      clientIp: getClientIp(c),
      targetId: body.storageId,
    });
    return c.json(result.ok());
  });
}
