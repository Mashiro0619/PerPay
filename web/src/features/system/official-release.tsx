import { useState } from "react";
import { AlertTriangleIcon, ArrowUpCircleIcon, CheckCircle2Icon, ExternalLinkIcon } from "lucide-react";
import type { OfficialUpdate } from "@/api/client";
import { Disclosure } from "@/components/disclosure";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle,
} from "@/components/ui/code-block";
import { Field, FieldLabel } from "@/components/ui/field";
import upgradeScript from "@/lib/compose-upgrade.sh?raw";
import { compactDateTime, dateTime } from "@/lib/format";
import { compareReleaseVersions, parseReleaseVersion } from "../../../../src/shared/release-version";

function UpgradeCommand({ version, confirm }: { version: string; confirm: boolean }) {
  const [acknowledged, setAcknowledged] = useState(false);
  // Only a validated version ever enters the bundled script. Release text is display-only.
  const command = upgradeScript.replace("__PERPAY_VERSION__", version).trim();
  return (
    <Disclosure label="Docker 升级命令">
      <div className="flex min-w-0 flex-col gap-3">
        <p className="text-xs wrap-anywhere text-muted-foreground">
          先备份数据库并单独保存主密钥。在原部署目录用 Bash 执行。自定义部署请设置 COMPOSE_PROJECT_NAME 和 COMPOSE_FILE，多文件部署请手动升级。
        </p>
        {confirm && (
          <Field orientation="horizontal">
            <FieldLabel className="cursor-pointer items-start text-sm">
              <Checkbox checked={acknowledged} onCheckedChange={setAcknowledged} className="mt-0.5" />
              我已核对 {version} 的兼容性和升级要求
            </FieldLabel>
          </Field>
        )}
        {(!confirm || acknowledged) && (
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>Bash 升级脚本</CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton value={command} />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap className="max-h-72">{command}</CodeBlockContent>
          </CodeBlock>
        )}
      </div>
    </Disclosure>
  );
}

export function OfficialRelease({ release, canUpgrade }: { release: OfficialUpdate; canUpgrade: boolean }) {
  const current = parseReleaseVersion(release.current_version);
  const latest = parseReleaseVersion(release.latest_version);
  const available = release.status === "update_available";
  if (!current || !latest ||
      release.release_url !== `https://github.com/Mashiro0619/PerPay/releases/tag/v${release.latest_version}` ||
      (available && compareReleaseVersions(release.current_version, release.latest_version) >= 0)) {
    return <p role="alert" className="text-xs text-destructive">版本信息无效，请重新检查更新。</p>;
  }
  const major = latest.core[0]! > current.core[0]!;
  const needsReview = available && (major || Boolean(release.breaking_changes));
  const Icon = available ? ArrowUpCircleIcon : CheckCircle2Icon;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium wrap-anywhere">
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {available
            ? `可更新至 ${release.latest_version}`
            : release.status === "ahead" ? `领先于官方版（${release.latest_version}）` : "已是最新版本"}
        </div>
        <Button variant="outline" size="xs" nativeButton={false}
          render={<a href={release.release_url} target="_blank" rel="noopener noreferrer" />}>
          GitHub 原文
          <ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">
        发布于 {dateTime(release.published_at).slice(0, 10)} · 检查于 {compactDateTime(release.checked_at)}
      </p>
      {needsReview && (
        <Alert variant="warning" role="status">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>{release.breaking_changes ? "此版本包含破坏性变更" : "跨主版本升级，可能不兼容"}</AlertTitle>
          <AlertDescription className="max-h-60 overflow-y-auto whitespace-pre-line wrap-anywhere">
            {release.breaking_changes ?? "发布说明未单独列出破坏性变更。升级前请核对现有接口、配置和数据能否继续使用。"}
          </AlertDescription>
        </Alert>
      )}
      {available && release.upgrade_notes && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">升级须知</span>
          <div className="max-h-52 overflow-y-auto text-sm leading-relaxed whitespace-pre-line wrap-anywhere text-muted-foreground">
            {release.upgrade_notes}
          </div>
        </div>
      )}
      {available && release.release_notes && (
        <Disclosure label="本次更新内容">
          <p className="max-h-60 overflow-y-auto text-sm leading-relaxed whitespace-pre-line wrap-anywhere">
            {release.release_notes}
          </p>
        </Disclosure>
      )}
      {available && canUpgrade && (
        <UpgradeCommand
          key={JSON.stringify([release.current_version, release.latest_version, release.breaking_changes, release.upgrade_notes, release.checked_at])}
          version={release.latest_version}
          confirm={needsReview}
        />
      )}
    </div>
  );
}
