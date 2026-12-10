import { AppError } from "./app-error.js";

export class UnprocessableEntityError extends AppError {
    constructor(
        message = "Unprocessable entity",
        code = "VALIDATION_FAILED",
        details = null
    ) {
        super(message, 422, code, details);
    }
}
