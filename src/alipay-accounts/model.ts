import { z } from "zod";
import { collectionCodeError, collectionCodeId } from "../shared/collection-code.ts";
import {
  productionProviderEnvironmentSchema, PRODUCTION_PROVIDER_REQUIRED_MESSAGE,
  type ProviderApplicationKeyChange, type ProviderSettings, type ProviderEnvironment,
} from "../settings/model.ts";

export const alipayAccountIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/);
export const MAX_FIXED_AMOUNT_CODES = 100;

/** One fixed-amount collection code; the amount is in integer cents. */
export interface AlipayFixedAmountCode {
  readonly amount_cents: number;
  readonly code_payload: string;
}

export const fixedAmountCodeInputSchema = z.object({
  amount_cents: z.number().int().min(1, "固定金额必须大于等于 0.01 元。").max(100_000_000, "固定金额不能超过 1,000,000 元。"),
  code_payload: z.string().trim().refine(value => collectionCodeError(value) === null, "请填写有效的支付宝收款码内容。"),
}).strict();

const fixedAmountCodesSchema = z.array(fixedAmountCodeInputSchema)
  .max(MAX_FIXED_AMOUNT_CODES, "固定金额收款码最多配置 100 个。")
  .superRefine((codes, context) => {
    const amounts = new Set<number>();
    const codeIds = new Set<string>();
    for (const code of codes) {
      if (amounts.has(code.amount_cents)) {
        context.addIssue({ code: "custom", path: [], message: "同一金额只能配置一个固定金额收款码。" });
      }
      amounts.add(code.amount_cents);
      const codeId = collectionCodeId(code.code_payload);
      if (codeId !== null) {
        if (codeIds.has(codeId)) {
          context.addIssue({ code: "custom", path: [], message: "同一账号内不能重复使用同一个支付宝收款码。" });
        }
        codeIds.add(codeId);
      }
    }
  });

function rejectGeneralCodeReuse(
  value: { readonly code_payload: string | null; readonly fixed_amount_codes?: readonly AlipayFixedAmountCode[] | undefined },
  context: z.RefinementCtx,
): void {
  if (value.code_payload === null || !value.fixed_amount_codes?.length) return;
  const generalId = collectionCodeId(value.code_payload);
  if (generalId !== null && value.fixed_amount_codes.some(code => collectionCodeId(code.code_payload) === generalId)) {
    context.addIssue({
      code: "custom",
      path: ["fixed_amount_codes"],
      message: "固定金额收款码不能与通用收款码使用同一个支付宝收款码。",
    });
  }
}
// Persisted namespace: the older singleton service generated primary/source:
// identities. Keep this distinction when ordering migrated ledger generations.
export const ALIPAY_ACCOUNT_GENERATION_PREFIX = "alipay:";
const fields = {
  name: z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u),
  enabled: z.boolean(),
  code_payload: z.string().trim().refine(value => collectionCodeError(value) === null, "请填写有效的支付宝收款码内容。").nullable(),
  environment: productionProviderEnvironmentSchema.default("PRODUCTION"),
  app_id: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/).nullable(),
  platform_public_key: z.string().trim().min(1).max(16 * 1024).nullable().optional(),
  private_key: z.string().trim().min(1).max(16 * 1024).optional(),
};
export const createAlipayAccountInputSchema = z.object({
  operation_id: z.uuidv4().optional(),
  ...fields, enabled: fields.enabled.default(true), code_payload: fields.code_payload.default(null),
  environment: fields.environment.default("PRODUCTION"), app_id: fields.app_id.default(null),
  fixed_amount_codes: fixedAmountCodesSchema.default([]),
}).strict().superRefine(rejectGeneralCodeReuse);
export const updateAlipayAccountInputSchema = z.object({
  ...fields,
  fixed_amount_codes: fixedAmountCodesSchema.optional(),
  revision: z.number().int().nonnegative(),
}).strict().superRefine(rejectGeneralCodeReuse);
export const alipayAccountRevisionSchema = z.object({ revision: z.number().int().nonnegative() }).strict();
export type CreateAlipayAccountInput = z.input<typeof createAlipayAccountInputSchema>;
export type UpdateAlipayAccountInput = z.input<typeof updateAlipayAccountInputSchema>;
export interface AlipayAccountSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly name: string;
  readonly enabled: boolean;
  readonly codePayload: string | null;
  readonly fixedAmountCodes: readonly AlipayFixedAmountCode[];
  readonly environment: "PRODUCTION" | "SANDBOX";
  readonly appId: string | null;
  readonly platformPublicKey: string | null;
  readonly providerAccountKey: string | null;
  readonly provider: ProviderSettings | null;
  readonly configured: boolean;
  readonly applicationKey: import("../settings/model.ts").ProviderApplicationKeyMaterial | null;
  readonly pendingApplicationKey: ProviderApplicationKeyChange | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}
export interface AlipayAccountView {
  readonly id: string;
  readonly revision: number;
  readonly name: string;
  readonly enabled: boolean;
  readonly code_payload: string | null;
  readonly fixed_amount_codes: readonly AlipayFixedAmountCode[];
  readonly environment: "PRODUCTION" | "SANDBOX";
  readonly app_id: string | null;
  readonly platform_public_key: string | null;
  readonly provider_account_key: string | null;
  readonly configured: boolean;
  readonly application_public_key: string | null;
  readonly application_key_fingerprint: string | null;
  readonly pending_application_key: {
    readonly change_id: string; readonly public_key: string; readonly fingerprint: string;
    readonly app_id: string; readonly environment: "PRODUCTION" | "SANDBOX"; readonly created_at: string;
  } | null;
  readonly sites: readonly { readonly client_id: string; readonly name: string }[];
  readonly deletable: boolean;
  readonly last_check: {readonly ok: boolean; readonly checked_at: string; readonly message: string} | null;
  readonly created_at: string;
  readonly updated_at: string;
}
export class AlipayAccountError extends Error {
  readonly code: "alipay_account_not_found" | "alipay_account_revision_conflict" |
    "alipay_account_creation_conflict" |
    "alipay_account_in_use" | "alipay_account_app_conflict" | "alipay_account_not_configured";
  constructor(code: AlipayAccountError["code"], message: string) {
    super(message);
    this.name = "AlipayAccountError";
    this.code = code;
  }
}

export function assertProductionAlipayEnvironment(environment: ProviderEnvironment): void {
  if (environment !== "PRODUCTION") {
    throw new AlipayAccountError("alipay_account_not_configured", PRODUCTION_PROVIDER_REQUIRED_MESSAGE);
  }
}
