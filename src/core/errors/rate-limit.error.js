import { AppError } from "./app-error.js";

export class RateLimitError extends AppError {
    constructor(
        message = "Too many requests, please try again later",
        code = "RATE_LIMITED",
        details = null
    ) {
        super(message, 429, code, details);
    }
}
