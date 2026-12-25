import { homedir } from "node:os";
import { join } from "node:path";

export interface AppPaths {
    home: string;
    configFile: string;
    tokenFile: string;
    stateDb: string;
    logsDir: string;
    logFile: string;
    uploadsDir: string;
    defaultMemosDataDir: string;
    defaultMemosBinary: string;
}

/** Resolve the per-user data home. Override with MEMOS_NOTES_HOME (tests, portable installs). */
export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
    const override = env.MEMOS_NOTES_HOME;
    if (override && override.trim()) return override.trim();
    const appData = env.APPDATA || join(homedir(), "AppData", "Roaming");
    return join(appData, "MemosNotes");
}

export function appPaths(home: string): AppPaths {
    const logsDir = join(home, "logs");
    return {
        home,
        configFile: join(home, "config.json"),
        tokenFile: join(home, "core-token.txt"),
        stateDb: join(home, "state.db"),
        logsDir,
        logFile: join(logsDir, "core.log"),
        uploadsDir: join(home, "uploads"),
        defaultMemosDataDir: join(home, "memos-data"),
        defaultMemosBinary: join(home, "memos", "memos.exe"),
    };
}
