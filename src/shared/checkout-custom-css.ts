export const CHECKOUT_CUSTOM_CSS_MAX_LENGTH = 4000;
const CHECKOUT_CUSTOM_CSS_MAX_OUTPUT_LENGTH = 8192;
const CHECKOUT_CUSTOM_CSS_MAX_RULES = 48;
const CHECKOUT_CUSTOM_CSS_MAX_SELECTORS_PER_RULE = 8;

// These are allowed for decoration, but can obscure critical payment details.
const DECORATIVE_ONLY_PROPERTIES = new Set([
  "opacity",
  "filter",
  "transform",
  "font-size",
  "margin",
  "margin-block",
  "margin-inline",
  "margin-top",
  "margin-bottom",
  "margin-left",
  "margin-right",
]);
const QR_PROPERTIES = new Set([
  "border-radius",
  "box-shadow",
]);
const ALLOWED_CSS_PROPERTIES = new Set([
  ...DECORATIVE_ONLY_PROPERTIES,
  ...QR_PROPERTIES,
  "accent-color",
  "align-items",
  "align-self",
  "backdrop-filter",
  "background",
  "background-blend-mode",
  "background-clip",
  "background-color",
  "background-image",
  "background-position",
  "background-repeat",
  "background-size",
  "border",
  "border-bottom",
  "border-bottom-color",
  "border-bottom-left-radius",
  "border-bottom-right-radius",
  "border-bottom-style",
  "border-bottom-width",
  "border-color",
  "border-left",
  "border-left-color",
  "border-left-style",
  "border-left-width",
  "border-right",
  "border-right-color",
  "border-right-style",
  "border-right-width",
  "border-style",
  "border-top",
  "border-top-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-top-style",
  "border-top-width",
  "border-width",
  "color",
  "column-gap",
  "font-family",
  "font-feature-settings",
  "font-style",
  "font-variant-numeric",
  "font-weight",
  "gap",
  "justify-content",
  "letter-spacing",
  "line-height",
  "max-width",
  "min-height",
  "outline",
  "outline-color",
  "outline-offset",
  "outline-style",
  "outline-width",
  "padding",
  "padding-block",
  "padding-bottom",
  "padding-inline",
  "padding-left",
  "padding-right",
  "padding-top",
  "row-gap",
  "text-align",
  "text-decoration",
  "text-shadow",
  "text-transform",
  "transition",
  "-webkit-backdrop-filter",
]);

const AMOUNT_SELECTOR_PATTERN = /(?:data-payable-amount|data-checkout-amount)/i;
const PAYMENT_DETAIL_SELECTOR_PATTERN =
  /(?:data-checkout-status|checkout-status-badge|data-countdown|checkout-adjustment-pill|checkout-breakdown|checkout-payment-instructions|checkout-instructions-(?:touch|desktop))/i;
const QR_CRITICAL_SELECTOR_PATTERN =
  /(?:data-qr-image|data-qr-trigger|data-qr-dialog|checkout-qr-box|\bimg\b)/i;
const PSEUDO_ELEMENT_PATTERN = /:{1,2}(?:before|after)\b/i;

const ALLOWED_CUSTOM_PROPERTY_PATTERN =
  /^--(?:checkout-|primary|card|background|foreground|muted|border|ring)[a-z0-9-]*$/;
const SAFE_PROPERTY_NAME_PATTERN = /^-?[a-z][a-z0-9-]{0,47}$/;
const SAFE_SELECTOR_PATTERN = /^[A-Za-z0-9\s.,#:[\]="'>+~*()_-]+$/;
const SAFE_MEDIA_CONDITION_PATTERN =
  /^@media\s+(?:only\s+screen\s+and\s+)?\(\s*(?:min-width|max-width|prefers-color-scheme|prefers-reduced-motion)\s*:\s*[a-z0-9.-]+(?:\s+[a-z0-9.-]+)*\s*\)(?:\s+and\s+\(\s*(?:min-width|max-width|prefers-color-scheme|prefers-reduced-motion)\s*:\s*[a-z0-9.-]+(?:\s+[a-z0-9.-]+)*\s*\))*$/i;

const FORBIDDEN_GLOBAL_PATTERN =
  /(?:@import|@charset|@namespace|@font-face|@keyframes|@property|url\s*\(|image-set\s*\(|image\s*\(|src\s*\(|cross-fade\s*\(|element\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|-moz-binding|behavior\s*:|!important|https?:|\/\/|\/\*|\*\/|<|<!--|-->|\\)/i;

const SAFE_BG_IMAGE_PATTERN =
  /^(?:none|(?:(?:repeating-)?(?:linear|radial|conic)-gradient\([^;{}<>]+\)(?:\s*,\s*(?:repeating-)?(?:linear|radial|conic)-gradient\([^;{}<>]+\))*))$/i;

const TRANSPARENT_COLOR_PATTERN =
  /(?:^|\s)(?:transparent|rgba\([^)]*,\s*0(?:\.0+)?\s*\)|hsla\([^)]*,\s*0(?:\.0+)?\s*\)|oklch\([^)]*\/\s*0(?:\.0+)?%?\s*\)|#[0-9a-f]{3,4}00?\b)/i;

export interface CustomCssSanitizeResult {
  readonly ok: true;
  readonly css: string;
}

export interface CustomCssSanitizeError {
  readonly ok: false;
  readonly error: string;
}

function cssError(error: string): CustomCssSanitizeError {
  return { ok: false, error };
}

function stripCssComments(input: string): string | null {
  if (!/["']|\/\*|\*\//.test(input)) return input;
  let start = 0;
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === '"' || ch === "'") {
      // Escapes are forbidden globally, so only the next matching quote can close this string.
      i = input.indexOf(ch, i + 1);
      if (i === -1) return null;
    } else if (ch === "/" && input[i + 1] === "*") {
      const end = input.indexOf("*/", i + 2);
      if (end === -1) return null;
      // Keep adjacent tokens separate even when the comment is empty.
      out += input.slice(start, i) + " ";
      start = end + 2;
      i = end + 1;
    } else if (ch === "*" && input[i + 1] === "/") {
      return null;
    }
  }
  out += input.slice(start);
  // Residual comment markers, even inside quoted strings, are never allowed.
  return out.includes("/*") || out.includes("*/") ? null : out;
}

// Selectors can quote only inside attributes. A declaration ends at a top-level
// semicolon even for a malformed bracket. Pass null to validate one value
// without splitting it, including any square brackets.
function scanCssList(text: string, separator: "," | ";" | null): string[] | "unbalanced" | "extra-paren" {
  const parts: string[] = [];
  let start = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      if (separator === "," && !brackets) return "unbalanced";
      i = text.indexOf(ch, i + 1);
      if (i === -1) return "unbalanced";
    } else if (ch === "(") {
      parens += 1;
    } else if (ch === ")") {
      parens -= 1;
      if (parens < 0) return "extra-paren";
    } else if (ch === "[" && separator !== ";") {
      brackets += 1;
    } else if (ch === "]" && separator !== ";") {
      brackets -= 1;
      if (brackets < 0) return "unbalanced";
    } else if (ch === separator && !parens && !brackets) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (parens || brackets) return "unbalanced";
  if (separator !== null) parts.push(text.slice(start).trim());
  return parts;
}

const CHECKOUT_ROOT = "[data-checkout-page]";
const ROOT_SELECTORS = [CHECKOUT_ROOT, ".checkout-page"];

function scopeSingleSelector(rawSelector: string): string | null {
  const sel = rawSelector.replace(/\s+/g, " ");
  if (!sel || sel.length > 200 || !SAFE_SELECTOR_PATTERN.test(sel) || /[>+~]$/.test(sel)) return null;
  if (sel === ":root" || sel === "body" || sel === "html") return CHECKOUT_ROOT;
  if (sel === ".dark") return ".dark " + CHECKOUT_ROOT;

  const prefix = sel.startsWith(".dark ") ? ".dark " : "";
  const rest = sel.slice(prefix.length);
  if (/^[>+~]/.test(rest)) return null;
  const root = ROOT_SELECTORS.find((selector) => rest.startsWith(selector));
  if (!root) return prefix + CHECKOUT_ROOT + " " + rest;
  const suffix = rest.slice(root.length);
  // A sibling combinator immediately after the root could escape the checkout.
  return /^\s*[+~]/.test(suffix) ? null : prefix + CHECKOUT_ROOT + suffix;
}

function compileRule(prelude: string, body: string): string | CustomCssSanitizeError {
  const selectors = scanCssList(prelude, ",");
  if (!Array.isArray(selectors) || selectors.includes("")) {
    return cssError("CSS 选择器格式无效或括号/引号未闭合。");
  }
  if (selectors.length > CHECKOUT_CUSTOM_CSS_MAX_SELECTORS_PER_RULE) {
    return cssError(`单条规则的选择器不能超过 ${CHECKOUT_CUSTOM_CSS_MAX_SELECTORS_PER_RULE} 个。`);
  }
  const scopedSelectors: string[] = [];
  for (const sel of selectors) {
    const scoped = scopeSingleSelector(sel);
    if (!scoped) {
      return cssError(`不支持的 CSS 选择器「${sel.slice(0, 36)}」。`);
    }
    scopedSelectors.push(scoped);
  }
  const selector = scopedSelectors.join(", ");
  const decls: string[] = [];
  const rawItems = scanCssList(body, ";");
  if (rawItems === "extra-paren") {
    return cssError("CSS 属性值中存在多余的右括号。");
  }
  if (rawItems === "unbalanced") {
    return cssError("CSS 属性值引号或括号未闭合。");
  }

  const qr = QR_CRITICAL_SELECTOR_PATTERN.test(selector);
  const critical = qr || AMOUNT_SELECTOR_PATTERN.test(selector);
  const details = PAYMENT_DETAIL_SELECTOR_PATTERN.test(selector);
  if (critical && PSEUDO_ELEMENT_PATTERN.test(selector)) {
    return cssError("出于支付安全限制，禁止对金额或二维码元素使用 ::before / ::after 伪元素。");
  }

  for (const item of rawItems) {
    if (!item) continue;
    const colonIndex = item.indexOf(":");
    if (colonIndex === -1) {
      return cssError(`无效的 CSS 声明：「${item.slice(0, 32)}」`);
    }
    const prop = item.slice(0, colonIndex).trim().toLowerCase();
    const val = item.slice(colonIndex + 1).trim();
    if (!prop || !val) {
      return cssError(`CSS 属性或取值为空：「${item.slice(0, 32)}」`);
    }
    if (
      !ALLOWED_CUSTOM_PROPERTY_PATTERN.test(prop) &&
      (!SAFE_PROPERTY_NAME_PATTERN.test(prop) || !ALLOWED_CSS_PROPERTIES.has(prop))
    ) {
      return cssError(`不支持的 CSS 属性「${prop}」（仅允许安全视觉样式与 --checkout-* 变量）。`);
    }
    if (FORBIDDEN_GLOBAL_PATTERN.test(val) || /[{}<>]/.test(val)) {
      return cssError(`属性「${prop}」包含不允许的外部链接、!important 或表达式。`);
    }
    if (!Array.isArray(scanCssList(val, null))) {
      return cssError(`属性「${prop}」括号或引号未闭合。`);
    }
    if (prop === "background-image" && !SAFE_BG_IMAGE_PATTERN.test(val)) {
      return cssError("background-image 仅允许使用 none 或安全 CSS 渐变函数。");
    }
    if (qr && !QR_PROPERTIES.has(prop)) {
      return cssError(`出于扫码安全限制，二维码图像元素不支持修改「${prop}」属性。`);
    }
    const obscuresPayment = DECORATIVE_ONLY_PROPERTIES.has(prop);
    const transparent = prop === "color" && TRANSPARENT_COLOR_PATTERN.test(val);
    if (critical && obscuresPayment) {
      return cssError(`出于支付完整性限制，金额或二维码元素不支持修改「${prop}」属性。`);
    }
    if (critical && transparent) {
      return cssError("出于支付完整性限制，禁止将应付金额颜色设为透明。");
    }
    if (val.length > 260) {
      return cssError(`属性「${prop}」取值过长。`);
    }
    // Existing sites may have saved these declarations before payment details became mandatory.
    // Drop them from the rendered CSS without invalidating the site's stored configuration.
    if (details && (obscuresPayment || transparent)) continue;
    decls.push(`${prop}: ${val};`);
  }

  return decls.length ? `${selector} { ${decls.join(" ")} }` : "";
}

function compileRules(css: string, parent?: { count: number }): string | CustomCssSanitizeError {
  const budget = parent ?? { count: 0 };
  const rules: string[] = [];
  let start = 0;
  let depth = 0;
  let prelude = "";
  // Ignore braces in quoted text. Leave nested blocks intact until @media is admitted.
  const tokens = /["'{}]/g;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(css))) {
    const ch = token[0];
    const i = token.index;
    if (ch === '"' || ch === "'") {
      const end = css.indexOf(ch, i + 1);
      if (end === -1) return cssError("CSS 选择器中存在未闭合的引号。");
      tokens.lastIndex = end + 1;
      continue;
    }
    if (ch === "{") {
      if (!depth) {
        prelude = css.slice(start, i).trim();
        if (!prelude) return cssError("存在缺少选择器的 CSS 规则。");
        start = i + 1;
      }
      depth += 1;
      continue;
    }
    if (!depth) return cssError("存在多余的闭合大括号 }。");
    depth -= 1;
    if (depth) continue;
    const inner = css.slice(start, i).trim();
    start = i + 1;

    if (prelude.startsWith("@")) {
      if (parent || !SAFE_MEDIA_CONDITION_PATTERN.test(prelude)) {
        return cssError(`不支持的 @ 规则「${prelude.slice(0, 36)}」（仅允许基础响应式与明暗 @media）。`);
      }
      const nested = compileRules(inner, budget);
      if (typeof nested !== "string") return nested;
      if (nested) rules.push(`${prelude} {\n${nested}\n}`);
      continue;
    }

    const rule = compileRule(prelude, inner);
    if (typeof rule !== "string") return rule;
    if (!rule) continue;
    budget.count += 1;
    if (budget.count > CHECKOUT_CUSTOM_CSS_MAX_RULES) {
      return cssError(`自定义 CSS 规则数量不能超过 ${CHECKOUT_CUSTOM_CSS_MAX_RULES} 条。`);
    }
    rules.push(rule);
  }
  if (depth) return cssError("CSS 大括号或引号未正确闭合。");
  if (css.slice(start).trim()) return cssError("存在缺少大括号的 CSS 规则。");
  return rules.join("\n");
}

/** Validate and scope each rule before embedding it in the checkout stylesheet. */
export function sanitizeCheckoutCustomCss(
  raw: string | null | undefined,
): CustomCssSanitizeResult | CustomCssSanitizeError {
  if (raw === null || raw === undefined) {
    return { ok: true, css: "" };
  }
  if (typeof raw !== "string") {
    return cssError("自定义 CSS 必须为文本。");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, css: "" };
  }
  if (trimmed.length > CHECKOUT_CUSTOM_CSS_MAX_LENGTH) {
    return cssError(`自定义 CSS 不能超过 ${CHECKOUT_CUSTOM_CSS_MAX_LENGTH} 字符。`);
  }
  // Reject control characters except \t, \n, \r
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
    return cssError("自定义 CSS 包含非法控制字符。");
  }

  const stripped = stripCssComments(trimmed);
  if (stripped === null) {
    return cssError("CSS 注释 /* ... */ 或引号未闭合，或包含非法注释嵌套。");
  }
  if (FORBIDDEN_GLOBAL_PATTERN.test(stripped)) {
    return cssError("出于安全限制，自定义 CSS 禁止使用 url()、image()、@import、@font-face、!important、data: 或反斜杠转义。");
  }

  const output = compileRules(stripped);
  if (typeof output !== "string") return output;
  if (output.length > CHECKOUT_CUSTOM_CSS_MAX_OUTPUT_LENGTH) {
    return cssError("编译后的自定义 CSS 体积超过安全上限。");
  }
  if (output.includes("/*") || output.includes("*/") || output.includes("<")) {
    return cssError("自定义 CSS 包含不安全标记。");
  }
  return { ok: true, css: output };
}

export function normalizeCheckoutCustomCss(
  value: unknown,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const check = sanitizeCheckoutCustomCss(trimmed);
  if (!check.ok) return undefined;
  return trimmed;
}

export interface CheckoutCustomCssSnippet {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly css: string;
}

export const CHECKOUT_CUSTOM_CSS_SNIPPETS: readonly CheckoutCustomCssSnippet[] = Object.freeze([
  {
    id: "neon-glow",
    label: "霓虹微光边框",
    description: "给主卡片和二维码框增添品牌霓虹外发光",
    css: `.checkout-card {\n  box-shadow: 0 0 0 1px var(--checkout-accent-border), 0 24px 64px -18px var(--checkout-accent-border);\n}\n.checkout-qr-frame {\n  box-shadow: 0 0 28px -6px var(--checkout-accent-border);\n}`,
  },
  {
    id: "editorial-amount",
    label: "巨幕金额排印",
    description: "加大金额视觉权重与精致字距",
    css: `[data-payable-amount] {\n  letter-spacing: -0.04em;\n  font-weight: 700;\n}\n.checkout-card {\n  border-width: 1.5px;\n}`,
  },
  {
    id: "frosted-luxury",
    label: "极致通透玻璃",
    description: "强化背景毛玻璃与高光内描边",
    css: `.checkout-card {\n  backdrop-filter: blur(26px) saturate(1.4);\n  -webkit-backdrop-filter: blur(26px) saturate(1.4);\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 28px 60px -24px rgba(0, 0, 0, 0.25);\n}`,
  },
  {
    id: "minimal-quiet",
    label: "零阴影平面极简",
    description: "去除全部投影，纯 1px 细线框",
    css: `.checkout-card,\n.checkout-qr-frame {\n  box-shadow: none;\n}\n.checkout-qr-frame {\n  border-width: 1px;\n}`,
  },
]);
