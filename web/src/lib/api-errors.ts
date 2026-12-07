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
  // Sites
  site_not_found: "找不到该业务网站，请刷新站点列表。",
  site_revision_conflict: "网站配置已在其他页面更新，请刷新核对后再保存。",
  site_operation_conflict: "网站操作与已有记录冲突，请刷新后重试。",
  site_client_id_conflict: "该公开 Client ID 已被占用，请更换后重试。",
  site_has_history: "该网站存在历史订单或账务记录，无法直接删除。",
  site_paused: "该业务网站已暂停接收新订单。",
  site_order_limit_exceeded: "该网站当前待付款订单数已达上限，请稍后再试。",
  site_secret_missing: "尚未生成站点密钥，请先在接口接入页初始化。",
  site_collection_required: "请至少为该网站绑定一个可用的收款账号。",
  site_collection_invalid: "收款账号路由配置无效，请检查账号状态与权重。",
  site_settings_moved: "该配置已迁移至对应业务网站的设置页。",
  // Alipay accounts
  alipay_account_not_found: "找不到该收款账号，请刷新账号列表。",
  alipay_accounts_unavailable: "收款账号服务暂不可用，请稍后重试。",
  alipay_account_revision_conflict: "收款账号配置已在其他页面更新，请刷新核对后再保存。",
  alipay_account_creation_conflict: "收款账号创建请求重复或冲突，请刷新核对。",
  alipay_account_in_use: "该收款账号仍被业务网站引用或存在未完结业务，请先解除绑定。",
  alipay_account_app_conflict: "该开放平台 AppID 已被其他收款账号使用。",
  alipay_account_not_configured: "收款账号尚未配置完成，请补齐收款码与密钥。",
  alipay_settings_moved: "收款账号配置已迁移至「收款账号」管理页。",
  // Archives
  archive_not_found: "找不到该历史归档，请刷新列表。",
  archive_deleted: "该历史归档已被删除。",
  archive_changed: "归档文件在下载前发生变化，请刷新后重试。",
  archive_empty: "所选截止日期前没有可归档的已完结订单。",
  archive_order_not_found: "该归档中未找到对应订单记录。",
  archive_delete_pending: "该归档正在删除中，请稍候刷新。",
  order_archived: "该订单已迁入历史归档，请前往归档详情查看。",
  // ePay
  epay_not_configured: "请先完成该网站的回调域名及易支付配置后再操作。",
  epay_order_conflict: "易支付订单号冲突，请更换商户单号。",
  epay_revision_conflict: "易支付配置已在其他页面更新，请刷新后重试。",
  epay_secret_missing: "易支付密钥尚未生成，请先启用并轮换密钥。",
  // Maintenance / Backup / Audit / Ledger
  maintenance_in_progress: "当前已有维护任务正在执行，请等待完成后重试。",
  maintenance_job_not_found: "找不到该维护任务记录。",
  maintenance_operation_conflict: "维护操作与已有任务冲突，请刷新查看状态。",
  maintenance_unavailable: "系统维护服务暂不可用，请检查运行状态。",
  service_stopping: "服务正在停止或重启，请稍后重试。",
  backup_list_unavailable: "暂时无法读取备份目录，请检查权限与挂载状态。",
  audit_event_not_found: "找不到该审计日志记录。",
  audit_query_unavailable: "审计日志查询服务暂不可用，请稍后重试。",
  ledger_scan_unavailable: "当前无法发起手动查账，请确认收款账号已就绪且无正在运行的扫描。",
  webhook_event_not_found: "找不到对应的回调事件记录。",
  webhook_signing_key_rollback: "不允许回滚到旧版回调签名密钥。",
  // Auth / Demo / Security
  admin_ip_not_allowed: "当前来源 IP 不在管理员访问白名单内。",
  demo_read_only: "当前为只读演示实例，已禁用写入与修改操作。",
  setup_token_invalid: "初始化口令不正确，请核对服务端启动日志中的口令。",
  forwarded_header_invalid: "反向代理转发头校验失败，请检查代理配置。",
  financial_clock_unavailable: "系统时钟异常，暂不能执行账务操作。",
  order_clock_unavailable: "系统时钟异常，暂不能创建或更新订单。",
  // Public / Protocol
  api_authentication_failed: "接口签名鉴权失败，请检查密钥与时间戳。",
  api_client_invalid: "无效的 API Client ID。",
  api_nonce_replayed: "检测到重复的请求 Nonce，请重新生成。",
  asset_not_found: "请求的静态资源不存在。",
  checkout_code_generation_failed: "收银台二维码生成失败，请稍后重试。",
  checkout_code_not_found: "找不到对应的收银台二维码。",
  checkout_logo_not_found: "未找到该站点的品牌 Logo。",
  checkout_not_found: "收银台链接不存在或已失效。",
  duplicate_json_key: "请求 JSON 包含重复字段。",
  event_not_found: "找不到请求的事件记录。",
  invalid_content_length: "请求体长度头部无效。",
  merchant_order_no_conflict: "商户单号已存在，请使用新的唯一单号。",
  public_checkout_rate_limited: "访问过于频繁，请稍后再试。",
  request_body_unreadable: "无法读取请求内容，请重试。",
  return_url_invalid: "回跳地址格式无效。",
  return_url_not_allowed: "回跳地址不在该网站允许的域名范围内。",
  route_not_found: "请求的接口路径不存在。",
  unsupported_media_type: "不支持的请求内容类型。",
};

/** Exact generic backend CJK phrases overridden by more accurate single-admin frontend copy. */
const OVERRIDE_GENERIC_CJK: Readonly<Record<string, ReadonlySet<string>>> = {
  invalid_credentials: new Set(["用户名或密码错误", "用户名或密码错误。"]),
};

export function apiErrorMessage(
  code: string | undefined,
  message: unknown,
  status: number | undefined,
): string {
  const applyBrand = (text: string) => text.replaceAll("PerPay", () => getSystemName());
  if (typeof message === "string" && /[\u3400-\u9fff]/u.test(message)) {
    const trimmed = message.trim();
    if (code && messages[code] && OVERRIDE_GENERIC_CJK[code]?.has(trimmed)) {
      return applyBrand(messages[code]);
    }
    return applyBrand(message);
  }
  if (code && messages[code]) return applyBrand(messages[code]);
  if (!status) return "无法连接服务，请检查网络后重试。";
  if (status === 401) return "登录已过期，请重新登录。";
  if (status === 403) return "安全校验未通过，请重新登录并核对访问地址。";
  if (status === 409) return "数据状态已变化，请重新读取并核对后再操作。";
  if (status === 429) return "请求过于频繁，请等待后再试。";
  if (status >= 500) return "服务暂时不可用，请稍后重试并检查运行状态。";
  if (status === 404) return "找不到请求的记录，请返回列表重新查找。";
  return `请求未完成（HTTP ${status}），请检查输入后重试。`;
}
