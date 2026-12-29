import { httpErrorMessages } from "../shared/http-error-messages.ts";

export type HttpErrorCode = keyof typeof httpErrorMessages;
export const HTTP_ERROR_CODES = Object.freeze(Object.keys(httpErrorMessages) as HttpErrorCode[]);
