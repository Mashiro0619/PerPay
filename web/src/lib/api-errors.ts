import { getSystemName } from "../branding";
const messages: Record<string, string> = {
  site_scope_conflict: "该收款证据涉及其他网站或账本冲突，请到「对账（全部网站）」处理。",
  invalid_credentials: "管理员密码不正确，请检查后重试。",
  identity_already_initialized: "系统已经初始化，请前往登录。",
  identity_not_initialized: "系统尚未初始化，请先创建管理员。",
  auth_rate_limited: "尝试过于频繁，请等待后再试。",
  password_work_busy: "密码处理繁忙，请稍后再试。",
  password_unchanged: "新密码不能与当前密码相同。",
  current_password_incorrect: "当前密码不正确。",
  session_invalid: "登录已过期，请重新登录。",
  csrf_invalid: "安全校验失败，请重新登录后再操作。",
  origin_not_allowed: "访问来源不匹配，请使用配置的系统地址并检查反向代理。",
  settings_revision_conflict:
    "配置已在其他页面或设备中更新。你的修改仍保留，请核对后重新读取配置。",
  settings_validation_failed:
    "配置未通过校验，请检查必填项、数值范围和密钥格式。",
  settings_unavailable: "无法读取系统配置，请查看运行状态后重试。",
  settings_not_configured: "请先完成系统配置，再执行此操作。",
  provider_application_key_missing:
    "尚未配置应用密钥对，请先在支付宝账号中生成密钥对，或导入已有应用私钥。",
  provider_application_key_rotation_not_supported:
    "不能直接覆盖当前应用私钥。请使用“更换应用密钥对”，上传到支付宝后再验证启用。",
  provider_application_key_change_pending:
    "已有待启用的新公钥，请先验证启用或放弃，再生成另一把公钥或切换支付宝应用。",
  provider_application_key_change_conflict:
    "此密钥变更已结束或与当前配置不符，请刷新后核对公钥和待启用状态。",
  provider_application_key_verification_failed:
    "支付宝验证未通过，当前密钥未更换。请确认新应用公钥已上传，并核对支付宝公钥后重试。",
  provider_switch_blocked: "仍有未完成的收款业务，暂时不能切换支付宝应用。",
  secret_not_found: "此密钥尚未配置，请先完成对应设置。",
  system_not_configured: "收款配置未完成，请前往系统设置。",
  system_not_ready: "已暂停接收新订单，请查看运行状态。",
  reconciliation_not_ready: "查账或对账尚未就绪，请等待一次成功运行后重试。",
  reconciliation_unavailable: "对账服务暂时不可用，请查看运行状态。",
  ledger_unavailable: "支付宝流水服务暂时不可用，请查看运行状态。",
  amount_slots_exhausted: "暂时没有可用的应付金额，请稍后重试或调整金额。",
  validation_failed: "输入未通过校验，请检查格式、必填项和数值范围。",
  invalid_json: "请求内容无效，请重新加载页面后再试。",
  request_body_too_large: "提交内容过大，请缩短内容后重试。",
  order_not_found: "找不到该订单，请核对订单号或返回订单列表。",
  order_already_closed: "该订单收银台已经关闭。",
  order_already_expired: "该订单已经过期，无需手动关闭。",
  order_close_not_allowed: "只有未付款且开放中的订单可以手动关闭收银台。",
  backup_not_found: "找不到该备份文件，请刷新备份列表后重试。",
  backup_changed: "备份文件在下载前已发生变化，请刷新备份列表后重试。",
  backup_unavailable: "当前无法读取该备份文件，请检查备份目录权限后重试。",
  ledger_entry_not_found: "找不到该流水，请重新读取支付宝流水。",
  candidate_not_found: "这条可能匹配的记录已不存在，请刷新后重试。",
  candidate_set_changed: "可能匹配的记录已变化，请刷新并核对后再操作。",
  match_not_found: "找不到该关联，请重新读取订单与流水。",
  match_state_conflict: "订单或流水状态已变化，请重新核对证据，不要重复确认。",
  financial_exception_not_found: "此账务异常已不存在，请刷新待处理列表。",
  ledger_conflict_not_found: "此账本冲突已不存在，请刷新列表。",
  ledger_conflict_state_conflict: "账本冲突状态已变化，请重新读取后再处理。",
  ledger_conflict_action_not_allowed:
    "当前冲突不允许此操作，请重新核对处理方式。",
  ledger_conflict_operation_conflict:
    "操作请求与已有冲突处理记录不一致，请刷新页面核对冲突处理结果。",
  operation_conflict: "操作请求与已执行的记录不一致，请刷新页面核对已有处理结果。",
  admin_operation_conflict: "操作请求已过期或与之前记录冲突，请刷新页面后重新操作。",
  work_item_not_found: "找不到提醒对应的记录，请刷新列表。",
  work_item_ended: "提醒已结束，无需恢复提醒。请刷新列表查看最新状态。",
  refund_mark_version_conflict:
    "退款标记已在其他请求中修改。请关闭窗口并刷新订单后重试，当前修改未覆盖已有记录。",
  refund_mark_not_allowed: "只有存在实收金额的已确认或争议订单可以标记退款。",
  refund_recording_retired:
    "退款流水登记已停用，请在订单详情中使用管理员退款标记。PerPay 不执行或验证退款。",
  idempotency_conflict: "该操作请求与之前提交的内容不一致，请先核对已有操作结果。",
  webhook_delivery_not_found: "找不到此通知记录，请刷新通知列表。",
  webhook_delivery_state_conflict:
    "通知状态已变化，请刷新后核对，避免重复发送。",
  webhook_payment_confirmation_revoked:
    "原付款确认已撤销，不能重新发送成功通知，请核对订单当前状态。",
  webhook_operation_conflict: "通知操作与已有记录不一致，请先核对发送记录。",
  webhook_disabled: "通知尚未启用，请检查通知设置。",
  webhook_target_inactive: "通知目标已停用，请核对通知设置后再操作。",
  webhook_target_not_allowed: "通知地址不在该网站允许的通知域名内，请检查网站通知设置。",
  webhook_target_invalid: "通知地址无效，请填写该网站允许的通知域名下的 HTTPS 地址。",
  webhook_unavailable: "通知服务暂时不可用，请查看运行状态。",
  webhook_signing_key_unavailable: "通知签名密钥暂不可用，请检查通知设置。",
  update_check_unavailable:
    "暂时无法检查官方更新，请稍后重试。此检查不影响收款。",
  update_check_rate_limited: "检查过于频繁，请稍后重试。",
  self_update_unavailable:
    "在线更新伴生服务未启用或暂时不可用，请使用升级助手中的手动命令，或检查 updater 容器状态。",
  update_in_progress: "已有在线更新任务正在执行，请等待当前更新完成。",
  internal_error: "服务处理失败，请稍后重试。",
};

export function apiErrorMessage(
  code: string | undefined,
  message: unknown,
  status: number | undefined,
): string {
  if (typeof message === "string" && /[\u3400-\u9fff]/u.test(message))
    return message;
  if (code && messages[code]) return messages[code].replaceAll("PerPay", () => getSystemName());
  if (!status) return "无法连接服务，请检查网络后重试。";
  if (status === 401) return "登录已过期，请重新登录。";
  if (status === 403) return "安全校验未通过，请重新登录并核对访问地址。";
  if (status === 409) return "数据状态已变化，请重新读取并核对后再操作。";
  if (status === 429) return "请求过于频繁，请等待后再试。";
  if (status >= 500) return "服务暂时不可用，请稍后重试并检查运行状态。";
  if (status === 404) return "找不到请求的记录，请返回列表重新查找。";
  return `请求未完成（HTTP ${status}），请检查输入后重试。`;
}
