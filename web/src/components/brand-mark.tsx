import { WalletCardsIcon } from "lucide-react";
import { cn } from "cn";

export function BrandMark({
  className,
  size = "default",
}: {
  className?: string;
  size?: "sm" | "default" | "lg";
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-primary text-primary-foreground",
        size === "sm" && "size-6 rounded-md [&_svg]:size-3.5",
        size === "default" && "size-7 rounded-lg [&_svg]:size-4",
        size === "lg" && "size-9 rounded-xl [&_svg]:size-5",
        className,
      )}
    >
      <WalletCardsIcon />
    </span>
  );
}
