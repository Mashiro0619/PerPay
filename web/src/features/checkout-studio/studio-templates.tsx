import { useId } from "react";
import type {
  CheckoutDesktopLayout,
  CheckoutStylePreset,
} from "../../../../src/shared/checkout-display";

/**
 * High-craft miniature visual thumbnail for each flagship Studio template preset,
 * unmistakably depicting its actual layout geometry, brand gradient and surface mood.
 */
export function PresetThumbnail({ preset }: { preset: CheckoutStylePreset }) {
  const layout = preset.patch.checkout_desktop_layout ?? "split";
  const isDark = preset.patch.checkout_theme_mode === "dark";
  const bg = preset.previewSurface;
  const primary = preset.previewSwatch;
  const secondary = preset.previewSecondary;
  const cardBg = isDark ? "#131920" : "#ffffff";
  const subtle = isDark ? "rgba(255,255,255,0.14)" : "rgba(17,17,20,0.12)";
  const mutedText = isDark ? "rgba(255,255,255,0.45)" : "rgba(17,17,20,0.34)";
  const uid = useId();
  const gradId = `preset-grad-${preset.id}-${uid}`;

  return (
    <span className="block aspect-[120/76] w-full overflow-hidden rounded-md ring-1 ring-foreground/10">
      <svg
        viewBox="0 0 120 76"
        className="block size-full"
        aria-hidden="true"
      >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={primary} />
          <stop offset="100%" stopColor={secondary} />
        </linearGradient>
      </defs>
      <rect width="120" height="76" fill={bg} />

      {layout === "showcase" && (
        <>
          <rect x="0" y="0" width="58" height="76" fill={`url(#${gradId})`} />
          <circle cx="13" cy="18" r="4" fill="#ffffff" fillOpacity="0.92" />
          <rect x="20" y="16" width="22" height="3.5" rx="1.5" fill="#ffffff" fillOpacity="0.9" />
          <rect x="9" y="30" width="32" height="6" rx="2" fill="#ffffff" fillOpacity="0.95" />
          <rect x="9" y="42" width="38" height="3" rx="1.5" fill="#ffffff" fillOpacity="0.45" />
          <rect x="9" y="49" width="28" height="3" rx="1.5" fill="#ffffff" fillOpacity="0.35" />
          <rect x="9" y="58" width="18" height="6" rx="3" fill="#ffffff" fillOpacity="0.22" />
          <rect x="67" y="11" width="44" height="54" rx="7" fill={cardBg} stroke={subtle} />
          <rect x="79" y="18" width="20" height="4" rx="2" fill={primary} />
          <rect x="77" y="26" width="24" height="24" rx="3.5" fill={primary} fillOpacity="0.14" stroke={primary} strokeOpacity="0.45" />
          <rect x="75" y="54" width="28" height="6" rx="3" fill={`url(#${gradId})`} />
        </>
      )}

      {layout === "terminal" && (
        <>
          <rect x="10" y="8" width="100" height="60" rx="3" fill={cardBg} stroke={subtle} />
          <rect x="10" y="8" width="100" height="10" rx="2" fill={isDark ? "#1a222c" : "#f1f3f5"} />
          <circle cx="17" cy="13" r="2" fill={primary} />
          <rect x="22" y="11.5" width="26" height="3" rx="1" fill={mutedText} />
          <rect x="86" y="10.5" width="18" height="5" rx="1.5" fill={primary} fillOpacity="0.24" />
          <line x1="10" y1="18" x2="110" y2="18" stroke={subtle} />
          <line x1="56" y1="18" x2="56" y2="68" stroke={subtle} />
          <rect x="16" y="24" width="18" height="2.5" rx="1" fill={primary} />
          <rect x="16" y="31" width="32" height="3.5" rx="1" fill={mutedText} />
          <rect x="16" y="38" width="24" height="2.5" rx="1" fill={subtle} />
          <rect x="16" y="48" width="32" height="2.5" rx="1" fill={subtle} />
          <rect x="64" y="24" width="18" height="2.5" rx="1" fill={primary} />
          <rect x="72" y="30" width="22" height="22" rx="2" fill="#ffffff" stroke={primary} strokeOpacity="0.7" />
          <rect x="65" y="56" width="36" height="6.5" rx="2" fill={primary} />
        </>
      )}

      {layout === "cashier" && (
        <>
          <rect x="20" y="6" width="80" height="64" rx="7" fill={cardBg} stroke={subtle} />
          <rect x="20" y="6" width="80" height="3" rx="1.5" fill={primary} />
          <rect x="26" y="13" width="22" height="3.5" rx="1.5" fill={mutedText} />
          <rect x="76" y="13" width="18" height="3.5" rx="1.5" fill={subtle} />
          <line x1="20" y1="20" x2="100" y2="20" stroke={subtle} />
          <rect x="46" y="24" width="28" height="4.5" rx="2" fill={primary} />
          <rect x="46" y="32" width="28" height="24" rx="3.5" fill="#ffffff" stroke={primary} strokeOpacity="0.55" />
          <rect x="46" y="32" width="28" height="5" rx="2" fill={primary} />
          <rect x="38" y="60" width="44" height="6" rx="3" fill={`url(#${gradId})`} />
        </>
      )}

      {layout === "receipt" && (
        <>
          <rect x="34" y="5" width="52" height="66" rx="2" fill={cardBg} stroke={subtle} />
          <rect x="34" y="5" width="52" height="3.5" fill={primary} />
          <rect x="47" y="12" width="26" height="3" rx="1" fill={mutedText} />
          <rect x="49" y="20" width="22" height="20" rx="2" fill={primary} fillOpacity="0.16" stroke={subtle} />
          <line x1="36" y1="46" x2="84" y2="46" stroke={mutedText} strokeDasharray="2.5 2" />
          <circle cx="34" cy="46" r="3.5" fill={bg} stroke={subtle} />
          <circle cx="86" cy="46" r="3.5" fill={bg} stroke={subtle} />
          <rect x="40" y="52" width="40" height="2.5" rx="1" fill={mutedText} />
          <rect x="40" y="58" width="28" height="2.5" rx="1" fill={subtle} />
          <rect x="42" y="63" width="36" height="4.5" rx="1.5" fill={primary} />
        </>
      )}

      {layout === "banner" && (
        <>
          <rect x="12" y="7" width="96" height="62" rx="7" fill={cardBg} stroke={subtle} />
          <rect x="12" y="7" width="96" height="19" rx="7" fill={`url(#${gradId})`} />
          <rect x="12" y="19" width="96" height="7" fill={`url(#${gradId})`} />
          <rect x="46" y="14" width="28" height="4" rx="2" fill="#ffffff" fillOpacity="0.92" />
          <rect x="12" y="26" width="42" height="43" fill={isDark ? "rgba(255,255,255,0.04)" : "rgba(17,17,20,0.03)"} />
          <rect x="18" y="33" width="28" height="3.5" rx="1.5" fill={mutedText} />
          <rect x="18" y="40" width="20" height="2.5" rx="1" fill={subtle} />
          <rect x="18" y="48" width="26" height="2.5" rx="1" fill={subtle} />
          <rect x="70" y="31" width="22" height="22" rx="3" fill={primary} fillOpacity="0.14" stroke={primary} strokeOpacity="0.45" />
          <rect x="64" y="57" width="34" height="6.5" rx="3.25" fill={`url(#${gradId})`} />
        </>
      )}

      {layout === "card" && (
        <>
          <rect x="14" y="9" width="92" height="58" rx="6" fill={cardBg} stroke={subtle} />
          <line x1="14" y1="20" x2="106" y2="20" stroke={subtle} />
          <rect x="20" y="13" width="22" height="3.5" rx="1.5" fill={mutedText} />
          <rect x="15" y="21" width="40" height="45" fill={isDark ? "rgba(255,255,255,0.04)" : "rgba(17,17,20,0.035)"} />
          <rect x="21" y="28" width="24" height="3" rx="1" fill={mutedText} />
          <rect x="21" y="35" width="18" height="2.5" rx="1" fill={subtle} />
          <rect x="70" y="26" width="22" height="22" rx="2.5" fill={primary} fillOpacity="0.16" stroke={subtle} />
          <rect x="64" y="53" width="34" height="6.5" rx="2" fill={primary} />
        </>
      )}

      {layout === "compact" && (
        <>
          <rect x="34" y="7" width="52" height="62" rx="7" fill={cardBg} stroke={subtle} />
          <rect x="49" y="14" width="22" height="4" rx="2" fill={primary} />
          <rect x="49" y="22" width="22" height="22" rx="3" fill={primary} fillOpacity="0.14" stroke={subtle} />
          <rect x="43" y="48" width="34" height="6" rx="2.5" fill={primary} />
          <rect x="41" y="58" width="38" height="6" rx="2" fill={subtle} />
        </>
      )}

      {layout === "split" && (
        <>
          <rect x="0" y="0" width="60" height="76" fill={isDark ? "#13171d" : "#f1f2f4"} />
          <line x1="60" y1="0" x2="60" y2="76" stroke={subtle} />
          <rect x="14" y="24" width="30" height="4" rx="1.5" fill={mutedText} />
          <rect x="14" y="32" width="22" height="3" rx="1" fill={subtle} />
          <rect x="14" y="41" width="32" height="3" rx="1" fill={subtle} />
          <rect x="78" y="19" width="24" height="24" rx="3" fill={primary} fillOpacity="0.15" stroke={subtle} />
          <rect x="72" y="49" width="36" height="7" rx="2.5" fill={primary} />
        </>
      )}
      </svg>
    </span>
  );
}

/** Crisp architectural wireframe icon for each of the 8 checkout layouts. */
export function LayoutWireframe({ layout }: { layout: CheckoutDesktopLayout }) {
  if (layout === "showcase") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="1" y="1" width="62" height="38" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="2" y="2" width="28" height="36" rx="3" fill="currentColor" fillOpacity="0.42" />
          <rect x="6" y="10" width="16" height="3.5" rx="1.5" fill="var(--background)" fillOpacity="0.88" />
          <rect x="6" y="17" width="19" height="2.5" rx="1" fill="var(--background)" fillOpacity="0.48" />
          <rect x="35" y="6" width="23" height="28" rx="3.5" fill="none" stroke="currentColor" strokeOpacity="0.45" />
          <rect x="41" y="11" width="11" height="11" rx="2" fill="currentColor" fillOpacity="0.32" />
          <rect x="39" y="25" width="15" height="4" rx="2" fill="currentColor" fillOpacity="0.55" />
        </svg>
      </span>
    );
  }
  if (layout === "terminal") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="4" y="3" width="56" height="34" rx="2" fill="none" stroke="currentColor" strokeOpacity="0.42" />
          <line x1="4" y1="10" x2="60" y2="10" stroke="currentColor" strokeOpacity="0.3" />
          <circle cx="9" cy="6.5" r="1.5" fill="currentColor" fillOpacity="0.7" />
          <line x1="30" y1="10" x2="30" y2="37" stroke="currentColor" strokeOpacity="0.25" />
          <rect x="8" y="15" width="16" height="2.5" rx="0.5" fill="currentColor" fillOpacity="0.38" />
          <rect x="8" y="21" width="12" height="2" rx="0.5" fill="currentColor" fillOpacity="0.22" />
          <rect x="39" y="14" width="12" height="12" rx="1" fill="currentColor" fillOpacity="0.35" />
          <rect x="35" y="29" width="20" height="4" rx="1" fill="currentColor" fillOpacity="0.55" />
        </svg>
      </span>
    );
  }
  if (layout === "cashier") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="11" y="2" width="42" height="36" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.34" />
          <rect x="11" y="2" width="42" height="2.5" rx="1" fill="currentColor" fillOpacity="0.6" />
          <line x1="12" y1="10" x2="52" y2="10" stroke="currentColor" strokeOpacity="0.2" />
          <rect x="26" y="13" width="12" height="12" rx="2" fill="currentColor" fillOpacity="0.38" />
          <rect x="21" y="27" width="22" height="3.5" rx="1.75" fill="currentColor" fillOpacity="0.55" />
          <rect x="16" y="33" width="32" height="3" rx="1" fill="currentColor" fillOpacity="0.16" />
        </svg>
      </span>
    );
  }
  if (layout === "split") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="1" y="1" width="62" height="38" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="2" y="2" width="29" height="36" rx="3" fill="currentColor" fillOpacity="0.09" />
          <line x1="32" y1="2" x2="32" y2="38" stroke="currentColor" strokeOpacity="0.22" />
          <rect x="7" y="12" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.35" />
          <rect x="7" y="18" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
          <rect x="41" y="10" width="14" height="14" rx="2" fill="currentColor" fillOpacity="0.35" />
          <rect x="39" y="27" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "banner") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="6" y="3" width="52" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="7" y="4" width="50" height="10" rx="3" fill="currentColor" fillOpacity="0.45" />
          <rect x="10" y="18" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.3" />
          <rect x="10" y="23" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
          <rect x="38" y="17" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <rect x="36" y="30" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "card") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="7" y="4" width="50" height="32" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
          <line x1="8" y1="11" x2="56" y2="11" stroke="currentColor" strokeOpacity="0.2" />
          <rect x="8" y="12" width="21" height="23" fill="currentColor" fillOpacity="0.08" />
          <rect x="11" y="17" width="13" height="2.5" rx="1" fill="currentColor" fillOpacity="0.3" />
          <rect x="37" y="15" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <rect x="35" y="29" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "receipt") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="18" y="3" width="28" height="34" rx="2" fill="none" stroke="currentColor" strokeOpacity="0.35" />
          <rect x="18" y="3" width="28" height="3" fill="currentColor" fillOpacity="0.55" />
          <rect x="26" y="9" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <line x1="21" y1="24" x2="43" y2="24" stroke="currentColor" strokeDasharray="2 2" strokeOpacity="0.45" />
          <rect x="22" y="28" width="20" height="2" rx="1" fill="currentColor" fillOpacity="0.28" />
          <rect x="22" y="32" width="14" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
        </svg>
      </span>
    );
  }
  return (
    <span className="block h-10 w-full">
      <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
        <rect x="17" y="3" width="30" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
        <rect x="26" y="8" width="12" height="12" rx="2" fill="currentColor" fillOpacity="0.38" />
        <rect x="23" y="23" width="18" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        <rect x="21" y="29" width="22" height="4" rx="1.5" fill="currentColor" fillOpacity="0.12" />
      </svg>
    </span>
  );
}
