import { AppError } from "./app-error.js";

export class LockedError extends AppError {
    constructor(
        message = "Resource is currently locked",
        code = "EDIT_LOCKED",
        details = null
    ) {
        super(message, 423, code, details);
    }
}
