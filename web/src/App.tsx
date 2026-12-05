import { useSystemName } from "./branding";

export function App() {
  const systemName = useSystemName();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-lg font-semibold tracking-tight">{systemName}</h1>
        <p className="text-sm text-muted-foreground">
          管理后台已清空，等待从 0 重建。
        </p>
      </div>
    </main>
  );
}
