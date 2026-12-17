// SPDX-License-Identifier: MIT
export const ORDER_ORIGIN_LABEL = {
  NATIVE: "原生 API",
  EPAY: "易支付",
  ADMIN_TEST: "后台测试",
  UNATTRIBUTED: "历史订单（来源不明）",
} as const;

export type OrderOrigin = keyof typeof ORDER_ORIGIN_LABEL;
