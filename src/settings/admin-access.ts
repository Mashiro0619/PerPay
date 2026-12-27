import type { DatabaseSync, StatementSync } from "node:sqlite";
import { z } from "zod";

import { statementFor } from "../database/statement.ts";
import { createIpPolicy } from "../infrastructure/network/ip-policy.ts";

function accessSchema(mode: "input" | "stored" | "recovery") {
  return z.strictObject({
    enabled: z.boolean(),
    cidrs: z.array(z.string().trim().min(1)).max(100),
  }).superRefine(({ enabled, cidrs }, context) => {
    const invalid = (message: string) => context.addIssue({ code: "custom", path: ["cidrs"], message });
    if (Buffer.byteLength(cidrs.join("\n")) > 8192) invalid("白名单内容不能超过 8 KB");

    // Disabled legacy rules and offline recovery only require valid CIDR syntax.
    try {
      if (mode === "input" || (mode === "stored" && enabled)) createAdminAccessPolicy(cidrs);
      else createIpPolicy(cidrs, true, false);
    } catch {
      const message = "请输入有效的 IP 或网段（例如 192.0.2.10 或 192.0.2.0/24）";
      invalid(mode === "recovery" ? message : message + "，不支持放行全部地址");
    }
    if (mode !== "recovery" && enabled && cidrs.length === 0) invalid("启用时至少需要一条规则");
  });
}

const storedAdminAccessSchema = accessSchema("stored");
const recoverableAdminAccessSchema = accessSchema("recovery");
export const adminAccessSchema = accessSchema("input");
export const adminAccessInputSchema = adminAccessSchema.safeExtend({
  revision: z.number().int().nonnegative(),
});
export type AdminAccess = z.infer<typeof adminAccessSchema>;
export type AdminAccessInput = z.infer<typeof adminAccessInputSchema>;

let cachedRawAccess: { raw: string; value: AdminAccess } | null = null;
let cachedPolicy: ReturnType<typeof createIpPolicy> | undefined;
const accessSql = "SELECT admin_access FROM runtime_configuration WHERE singleton_key = 1";
const currentAccess = statementFor(accessSql);

function storedAccessJson(statement: StatementSync): string {
  const row = statement.get() as { admin_access: string } | undefined;
  if (!row) throw new Error("runtime configuration singleton is missing");
  return row.admin_access;
}

export function parseStoredAdminAccess(raw: string): AdminAccess {
  if (cachedRawAccess?.raw !== raw) {
    cachedRawAccess = { raw, value: storedAdminAccessSchema.parse(JSON.parse(raw)) };
  }
  const { enabled, cidrs } = cachedRawAccess.value;
  return { enabled, cidrs: [...cidrs] };
}

export function readAdminAccess(connection: DatabaseSync): AdminAccess {
  return parseStoredAdminAccess(storedAccessJson(currentAccess(connection)));
}

/** Integrity checks must exercise both SQL preparation and parsing independently of runtime caches. */
export function inspectAdminAccess(connection: DatabaseSync, recoverable = false): AdminAccess {
  const schema = recoverable ? recoverableAdminAccessSchema : storedAdminAccessSchema;
  return schema.parse(JSON.parse(storedAccessJson(connection.prepare(accessSql))));
}

/** Reads persisted allowlist syntax for offline disable recovery even if an enabled legacy rule fails strict checks. */
export function readRecoverableAdminAccess(connection: DatabaseSync): AdminAccess {
  return inspectAdminAccess(connection, true);
}

export function createAdminAccessPolicy(cidrs: readonly string[]) {
  if (!cachedPolicy || !sameRules(cachedPolicy.cidrs, cidrs)) {
    cachedPolicy = createIpPolicy(cidrs, true);
  }
  return cachedPolicy;
}

function sameRules(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
