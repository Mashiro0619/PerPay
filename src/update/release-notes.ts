export interface ReleaseNotes {
  readonly breaking_changes?: string;
  readonly upgrade_notes?: string;
  readonly release_notes?: string;
}

type Section = keyof ReleaseNotes;

// Read only the selected GitHub release. Never turn its Markdown, links or
// example commands into HTML, executable actions or arguments to the updater.
function plain(line: string): string {
  return line
    .replace(/!\[[^[\]]*\]\([^()]*\)/g, "")
    .replace(/\[([^[\]]+)\]\([^()]*\)/g, "$1")
    .replace(/<[^<>]*>/g, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim();
}

const breaking = /^(?:破坏性(?:变更|更新|更改|改动|变化)|不兼容(?:变更|更新|改动|变化)|breaking[ -]changes?|\[breaking\])(?:\s*[:：]\s*|\s+|(?=[（(])|$)/i;
const upgrade = /^(?:升级前必读|升级须知|升级指南|升级步骤|升级说明|升级与恢复|迁移(?:指南|说明|步骤)|upgrade notes?|migration guide)(?:\s*[:：]\s*|\s+|(?=[（(])|$)/i;
const none = /^(?:无|暂无|没有|none|n\/a)[.。]?$/i;

function excerpt(lines: string[], limit: number): string {
  const text = lines.join("\n").trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function releaseNotes(body: unknown, name: unknown): ReleaseNotes {
  const sections: Record<Section, string[]> = { breaking_changes: [], upgrade_notes: [], release_notes: [] };
  let section: Section = "release_notes";
  let depth = 0;
  let fence = "";
  let declared = typeof name === "string" && /\[breaking\]|【破坏性(?:更新|变更)】/i.test(name);
  const source = typeof body === "string" ? body.replace(/<!--[\s\S]*?(?:-->|$)/g, "") : "";
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      continue;
    }
    const marker = /^(`{3,}|~{3,})/.exec(line);
    if (marker) { fence = marker[1]!; continue; }
    if (/^(?: {4}|\t|<)/.test(raw) || line.startsWith("<")) continue;
    const heading = /^(#{1,6})\s+/.exec(line);
    const label = plain(line.replace(/^(?:#{1,6}\s+|[-*+]\s+|>\s*)/, "")).replace(/^(?:⚠️?|🚨|❗)\s*/u, "");
    if (!label) continue;
    if (heading) {
      const level = heading[1]!.length;
      if (label === "镜像与附件") break;
      if (level === 1 && /^PerPay\b/i.test(label)) continue;
      if (level <= depth) section = "release_notes";
    }
    const notice = breaking.test(label) ? "breaking_changes" : upgrade.test(label) ? "upgrade_notes" : null;
    if (notice) {
      if (heading) {
        section = notice;
        depth = heading[1]!.length;
      }
      const detail = label.replace(notice === "breaking_changes" ? breaking : upgrade, "");
      if (!none.test(detail)) {
        if (notice === "breaking_changes") declared = true;
        if (detail) sections[notice].push(detail);
      }
      continue;
    }
    sections[section].push(/^[-*+]\s/.test(line) ? "• " + label : label);
  }
  const changes = excerpt(sections.breaking_changes, 2000);
  const migration = excerpt(sections.upgrade_notes, 2000);
  const notes = excerpt(sections.release_notes, 4000);
  return {
    ...(declared && !none.test(changes.replace(/^• /, ""))
      ? { breaking_changes: changes || "此版本标有破坏性变更，请核对发布说明。" } : {}),
    ...(migration ? { upgrade_notes: migration } : {}),
    ...(notes ? { release_notes: notes } : {}),
  };
}
