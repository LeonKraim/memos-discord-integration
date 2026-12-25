/** Small helpers shared by fake-memos based tests. */
export { FakeMemos, defaultServerTags } from "./fake-memos.ts";
import { FakeMemos } from "./fake-memos.ts";

/** Seed the fake with an owner user and a PAT; returns the PAT. */
export function seedToken(fake: FakeMemos, username = "owner", pat = "memos_pat_owner_token"): string {
    if (!fake.users.has(username)) {
        fake.users.set(username, { username, password: "pw", displayName: username });
    }
    fake.pats.set(pat, { username, description: "test" });
    return pat;
}
