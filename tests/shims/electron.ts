/**
 * Minimal Electron type/runtime shim so `native.ts` typechecks and unit tests
 * can import it without Electron installed. `dialog.showOpenDialog` delegates
 * to a swappable implementation for tests.
 */
export interface IpcMainInvokeEvent {
    sender?: unknown;
}

export interface OpenDialogOptions {
    title?: string;
    defaultPath?: string;
    properties?: string[];
}

export interface OpenDialogReturnValue {
    canceled: boolean;
    filePaths: string[];
}

export const dialog = {
    impl: async (_options: OpenDialogOptions): Promise<OpenDialogReturnValue> => ({ canceled: true, filePaths: [] }),
    async showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
        return dialog.impl(options);
    },
};
