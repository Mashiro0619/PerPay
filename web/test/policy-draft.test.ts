import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { usePolicyDraft } from "@/features/sites/use-policy-draft";
import { siteFields } from "./fixtures";

it("commits only appearance, keeping sibling edits and changes made after submission", () => {
  const site = siteFields("shop", "Saved", 5, {
    accepting_orders: true, notifications_enabled: false, notification_origin: null, return_origin: null,
  });
  const { result } = renderHook(() => usePolicyDraft(site, value => value.configuration, true)!);
  const edit = (name: string) => result.current.setDisplay({
    ...result.current.draft.policy.display, checkout_name: name,
  });

  act(() => {
    result.current.patch({ name: "Local" });
    edit("Submitted");
  });
  const { payload, accept } = result.current;
  expect(payload.name).toBe("Saved");
  expect(payload.policy.display.checkout_name).toBe("Submitted");
  expect(result.current.studioProps()).toMatchObject({ dirty: true, otherDirty: true });

  act(() => edit("Later"));
  act(() => accept({ ...site, revision: 6, configuration: payload }));
  expect(result.current.revision).toBe(6);
  expect(result.current.draft.name).toBe("Local");
  expect(result.current.payload.policy.display.checkout_name).toBe("Later");

  act(() => result.current.studioProps().onReset());
  expect(result.current.draft.policy.display.checkout_name).toBe("Submitted");
  expect(result.current.studioProps()).toMatchObject({ dirty: false, otherDirty: true });
});
