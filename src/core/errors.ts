import type { RpcErrorCode } from "../shared/protocol.ts";

/** Domain error carrying the RPC error code returned to the plugin. */
export class UserError extends Error {
    readonly code: RpcErrorCode;
    constructor(code: RpcErrorCode, message: string) {
        super(message);
        this.name = "UserError";
        this.code = code;
    }
}

export function invalidInput(message: string): UserError {
    return new UserError("invalid_input", message);
}

export function notFound(message: string): UserError {
    return new UserError("not_found", message);
}
