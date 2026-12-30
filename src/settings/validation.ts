// SPDX-License-Identifier: MIT
export class SettingsError extends Error {
  readonly code:
    | "settings_revision_conflict"
    | "settings_not_configured"
    | "provider_application_key_missing"
    | "provider_switch_blocked"
    | "provider_application_key_rotation_not_supported"
    | "provider_application_key_change_pending"
    | "provider_application_key_change_conflict"
    | "provider_application_key_verification_failed";

  constructor(code: SettingsError["code"], message: string) {
    super(message);
    this.name = "SettingsError";
    this.code = code;
  }
}

/** Safe field hints only; neither the supplied key nor crypto internals reach HTTP. */
export class SettingsFieldError extends RangeError {
  readonly field: string;
  readonly hint: string;
  constructor(field: string, hint: string, message = hint, options?: ErrorOptions) {
    super(message, options);
    this.field = field;
    this.hint = hint;
  }
}
