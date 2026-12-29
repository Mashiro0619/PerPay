import { isValidElement, useLayoutEffect, useState, type ReactElement } from "react";

type DialogProps = {
  open?: boolean | undefined;
  actionsRef?: unknown;
  handle?: unknown;
  children?: unknown;
};

/** Defer a controlled popup with no inline trigger until its first opening. */
export function useDialogRoot<P extends DialogProps>(props: P, content: ReactElement["type"]) {
  const idle = props.open === false && !props.handle && !props.actionsRef
    && isValidElement(props.children) && props.children.type === content;
  const [ready, setReady] = useState(!idle);

  // Base UI needs a closed render before opening to start its enter transition.
  // Keep the root thereafter so it owns exit animation and focus restoration.
  useLayoutEffect(() => {
    if (!idle && !ready) setReady(true);
  }, [idle, ready]);

  if (ready) return props;
  return idle ? null : { ...props, open: false };
}
