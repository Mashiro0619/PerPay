import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { DirtyBar } from "@/components/dirty-bar";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useDraftNavigation } from "@/context/drafts";
import { useDraftSave } from "@/hooks/use-revision-draft";
import { CheckoutStudio, type CheckoutStudioProps } from "./checkout-studio";

interface StudioWorkspaceProps extends Pick<CheckoutStudioProps,
  "siteId" | "orderPolicy" | "value" | "onChange" | "disabled" | "saving"
> {
  title: string;
  backTo: string;
  dirty: boolean;
  otherDirty: boolean;
  withinSettings: (pathname: string) => boolean;
  onSave: () => Promise<boolean>;
  onReset: () => void;
}

export function StudioWorkspace({
  title, backTo, dirty, otherDirty, withinSettings, onSave, onReset, ...studio
}: StudioWorkspaceProps) {
  const navigate = useNavigate();
  const { blockedNavigation } = useDraftNavigation();
  const [invalid, setInvalid] = useState(false);
  const { saving: exiting, save: exit } = useDraftSave();
  const changed = dirty || invalid;
  const { saving = false, disabled } = studio;
  const leavingOtherChanges = otherDirty && blockedNavigation && !withinSettings(blockedNavigation.pathname);

  const back = () => {
    if (saving) return;
    if (window.history.state?.idx > 0) void navigate(-1);
    else void navigate(backTo, { replace: true });
  };

  const saveAndLeave = () => {
    if (!blockedNavigation || disabled || invalid || saving || !dirty) return;
    return exit(async () => {
      if (await onSave()) blockedNavigation.proceed();
      else blockedNavigation.reset();
    });
  };

  // A browser Back during an ordinary save must not discard a failed write.
  useEffect(() => {
    if (blockedNavigation && saving && !exiting) blockedNavigation.reset();
  }, [blockedNavigation, saving, exiting]);

  return (
    <>
      <CheckoutStudio
        {...studio}
        title={title}
        onBack={back}
        dirty={dirty}
        onValidationChange={setInvalid}
        onSave={() => void onSave()}
        onReset={onReset}
      />
      <DirtyBar
        headless
        customLeavePrompt={changed}
        dirty={changed || otherDirty}
        saving={saving}
        disabled={invalid || !dirty || disabled}
        allowPathname={(path) => !changed && withinSettings(path)}
        message="网站设置有未保存的更改"
        onSave={() => void onSave()}
        onBlockedSave={() => {
          if (invalid) toast.add({ title: "请检查收银台的自定义样式和颜色", type: "warning" });
        }}
        onReset={onReset}
      />
      <AlertDialog
        open={Boolean(blockedNavigation) && (!saving || exiting)}
        onOpenChange={(open) => {
          if (!open && !saving && !exiting) blockedNavigation?.reset();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>退出收银台工坊？</AlertDialogTitle>
            <AlertDialogDescription>
              {invalid ? "自定义样式或颜色有误，请修正后再保存。" : "收银台外观有未保存的更改。"}
              {leavingOtherChanges && "离开设置页还会丢失其他未保存的设置。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving || exiting}>继续编辑</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={saving || exiting}
              onClick={() => {
                onReset();
                blockedNavigation?.proceed();
              }}
            >
              放弃并退出
            </Button>
            <Button disabled={disabled || invalid || saving || exiting || !dirty} onClick={() => void saveAndLeave()}>
              <ButtonBusyContent pending={exiting}>保存并退出</ButtonBusyContent>
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
