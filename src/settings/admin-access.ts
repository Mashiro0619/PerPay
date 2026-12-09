import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { createIpPolicy } from "../infrastructure/network/ip-policy.ts";
export const adminAccessSchema = z
  .object({
    enabled: z.boolean(),
    cidrs: z.array(z.string().trim().min(1)).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if (Buffer.byteLength(value.cidrs.join("\n"), "utf8") > 8192)
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "白名单内容不能超过 8 KB",
      });
    try {
      createAdminAccessPolicy(value.cidrs);
    } catch {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "请输入有效的 IP 或网段（例如 192.0.2.10 或 192.0.2.0/24），不支持放行全部地址",
      });
    }
    if (value.enabled && value.cidrs.length === 0)
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "启用时至少需要一条规则",
      });
  });

const storedAdminAccessSchema = z
  .object({
    enabled: z.boolean(),
    cidrs: z.array(z.string().trim().min(1)).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if (Buffer.byteLength(value.cidrs.join("\n"), "utf8") > 8192) {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "白名单内容不能超过 8 KB",
      });
    }
    try {
      // Enabled allowlists must satisfy current strict wildcard restrictions,
      // while disabled legacy rules stored by older versions only require valid
      // IP/CIDR syntax so database upgrades and backups are never blocked.
      if (value.enabled) {
        createAdminAccessPolicy(value.cidrs);
      } else {
        createIpPolicy(value.cidrs, true, false);
      }
    } catch {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "请输入有效的 IP 或网段（例如 192.0.2.10 或 192.0.2.0/24），不支持放行全部地址",
      });
    }
    if (value.enabled && value.cidrs.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "启用时至少需要一条规则",
      });
    }
  });

const recoverableAdminAccessSchema = z
  .object({
    enabled: z.boolean(),
    cidrs: z.array(z.string().trim().min(1)).max(100),
  })
  .strict()
  .superRefine((value, context) => {
    if (Buffer.byteLength(value.cidrs.join("\n"), "utf8") > 8192) {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "白名单内容不能超过 8 KB",
      });
    }
    try {
      createIpPolicy(value.cidrs, true, false);
    } catch {
      context.addIssue({
        code: "custom",
        path: ["cidrs"],
        message: "请输入有效的 IP 或网段（例如 192.0.2.10 或 192.0.2.0/24）",
      });
    }
  });

export const adminAccessInputSchema = adminAccessSchema.safeExtend({
  revision: z.number().int().nonnegative(),
});
export type AdminAccess = z.infer<typeof adminAccessSchema>;
export type AdminAccessInput = z.infer<typeof adminAccessInputSchema>;

let cachedRawAccess: { raw: string; value: AdminAccess } | null = null;
let cachedPolicy: { key: string; policy: ReturnType<typeof createIpPolicy> } | null = null;

export function readAdminAccess(connection: DatabaseSync): AdminAccess {
  const row = connection
    .prepare(
      "SELECT admin_access FROM runtime_configuration WHERE singleton_key = 1",
    )
    .get() as { admin_access: string } | undefined;
  if (!row) throw new Error("runtime configuration singleton is missing");
  if (cachedRawAccess?.raw === row.admin_access) {
    return { enabled: cachedRawAccess.value.enabled, cidrs: [...cachedRawAccess.value.cidrs] };
  }
  const parsed = storedAdminAccessSchema.parse(JSON.parse(row.admin_access));
  cachedRawAccess = { raw: row.admin_access, value: { enabled: parsed.enabled, cidrs: [...parsed.cidrs] } };
  return parsed;
}

/** Reads persisted allowlist syntax for offline disable recovery even if an enabled legacy rule fails strict checks. */
export function readRecoverableAdminAccess(connection: DatabaseSync): AdminAccess {
  const row = connection
    .prepare(
      "SELECT admin_access FROM runtime_configuration WHERE singleton_key = 1",
    )
    .get() as { admin_access: string } | undefined;
  if (!row) throw new Error("runtime configuration singleton is missing");
  return recoverableAdminAccessSchema.parse(JSON.parse(row.admin_access));
}

export function createAdminAccessPolicy(cidrs: readonly string[]) {
  const key = cidrs.join("\0");
  if (cachedPolicy?.key === key) return cachedPolicy.policy;
  const policy = createIpPolicy(cidrs, true);
  cachedPolicy = { key, policy };
  return policy;
}
