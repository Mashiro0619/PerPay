import { getSystemName } from "../branding";
import { httpErrorMessages } from "../../../src/shared/http-error-messages";

const messages: Readonly<Record<string, string | null>> = httpErrorMessages;

export function apiErrorMessage(
  code: string | undefined,
  message: unknown,
  status: number | undefined,
): string {
  const applyBrand = (text: string) => text.replaceAll("PerPay", () => getSystemName());
  const local = code && Object.hasOwn(messages, code) ? messages[code] : undefined;
  if (typeof message === "string" && /[\u3400-\u9fff]/u.test(message)) {
    const generic = code === "invalid_credentials" && /^用户名或密码错误。?$/u.test(message.trim());
    return applyBrand(generic && local ? local : message);
  }
  if (local) return applyBrand(local);
  if (!status) return "无法连接服务，请检查网络后重试。";
  if (status === 401) return "登录已过期，请重新登录。";
  if (status === 403) return "安全校验未通过，请重新登录并核对访问地址。";
  if (status === 409) return "数据状态已变化，请重新读取并核对后再操作。";
  if (status === 429) return "请求过于频繁，请等待后再试。";
  if (status >= 500) return "服务暂时不可用，请稍后重试并检查运行状态。";
  if (status === 404) return "找不到请求的记录，请返回列表重新查找。";
  return `请求未完成（HTTP ${status}），请检查输入后重试。`;
}
