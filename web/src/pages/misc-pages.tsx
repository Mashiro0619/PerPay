import { Link, useNavigate } from "react-router";
import { ArrowLeftIcon, CompassIcon } from "lucide-react";
import { PageShell } from "@/components/page-header";
import { TestPaymentForm } from "@/components/test-payment-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";

export function TestPaymentPage() {
  return (
    <PageShell width="sm">
      <div data-private-surface="">
        <Card className="bg-card shadow-xs">
          <CardHeader className="border-b border-border/75">
            <CardTitle>新建测试订单</CardTitle>
            <CardDescription>
              创建一笔小额订单（¥0.01 至 ¥100.00），验证收银台、支付宝自动查账与回调链路。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TestPaymentForm />
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}

export function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <PageShell width="sm" className="flex-1 justify-center py-12">
      <Card className="overflow-hidden bg-card py-0 shadow-xs">
        <Empty className="min-h-64 border-0 py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CompassIcon aria-hidden="true" />
            </EmptyMedia>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">页面不存在</h1>
            <EmptyDescription>
              你访问的管理端地址无效或已迁移，可以返回上一页或回到总览继续操作。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void navigate(-1)}>
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                返回上一页
              </Button>
              <Button size="sm" render={<Link to="/" />} nativeButton={false}>
                返回总览
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      </Card>
    </PageShell>
  );
}
