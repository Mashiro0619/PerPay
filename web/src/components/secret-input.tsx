import { useState, type ComponentProps } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

type SecretInputProps = Omit<ComponentProps<"input">, "type"> & {
  subject: string;
  autoComplete: string;
  large?: boolean;
};

export function SecretInput({ subject, large, ...input }: SecretInputProps) {
  // Setup can become login in place. Mask the new purpose without remounting or refocusing.
  const [revealedFor, setRevealedFor] = useState<string | null>(null);
  const visible = revealedFor === input.autoComplete;
  if (revealedFor !== null && !visible) setRevealedFor(null);

  return (
    <InputGroup className={large ? "h-10 md:h-10" : undefined}>
      <InputGroupInput {...input} type={visible ? "text" : "password"} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          type="button"
          size={large ? "icon-sm" : "icon-xs"}
          aria-label={`${visible ? "隐藏" : "显示"}${subject}`}
          aria-pressed={visible}
          disabled={input.disabled}
          onClick={() => setRevealedFor(visible ? null : input.autoComplete)}
        >
          {visible ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
