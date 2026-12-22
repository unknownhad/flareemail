import { HttpError } from "./errors";
import type { Account, Env } from "./types";
import { mailboxAddresses } from "./validation";

export const OWNER = "owner";
const denied = () => new HttpError(403, "This mailbox is private. Access denied.");

// The original list remains exclusively the owner's. New addresses must be
// explicitly reserved for members before they can be assigned in the app.
export function addressPools(env: Env) {
  const owner = mailboxAddresses(env);
  const members = env.MEMBER_ADDRESSES?.trim()
    ? mailboxAddresses({ MAILBOX_ADDRESSES: env.MEMBER_ADDRESSES }) : [];
  const all = [...owner, ...members];
  if (new Set(all).size !== all.length || all.some((address) => address.includes("*")) ||
      members.includes(env.OWNER_EMAIL.toLowerCase()) || members.includes(env.FORWARD_TO?.toLowerCase())) {
    throw new HttpError(503, "Check the workspace address configuration. Each exact address must appear once.");
  }
  return { owner, members };
}

export function independentLogin(env: Env, login: string) {
  const { owner, members } = addressPools(env);
  return login !== env.OWNER_EMAIL.toLowerCase() && login !== env.FORWARD_TO?.toLowerCase() &&
    ![...owner, ...members].some((address) => address.split("@")[1] === login.split("@")[1]);
}

function reserveOwnerAddresses(db: D1Database, addresses: string[]) {
  return db.prepare(`INSERT OR IGNORE INTO mailboxes(address, user_id)
    SELECT value, 'owner' FROM json_each(?)`).bind(JSON.stringify(addresses)).run();
}

type Identity = {
  id: string; login: string | null; issuer: string | null; subject: string | null;
  revision: number; addresses: string;
};

// Called only after Access signature, issuer, audience and expiry verification.
// A permitted login is pinned to one issuer + subject on first use. Concurrent
// first logins must re-read the winner; a changed subject never inherits data.
export async function resolveAccount(env: Env, login: string, issuer: string, subject: string): Promise<Account> {
  const db = env.MAIL_DB;
  const owner = login === env.OWNER_EMAIL.toLowerCase();
  const pools = addressPools(env);
  if (!owner && !independentLogin(env, login)) throw denied();
  const read = () => db.prepare(`SELECT id, login, issuer, subject, revision,
      (SELECT json_group_array(address) FROM mailboxes WHERE user_id = workspace_users.id) AS addresses
    FROM workspace_users WHERE active=1 AND ${owner ? "id='owner'" : "id<>'owner' AND login=?"}`)
    .bind(...(owner ? [] : [login])).first<Identity>();
  let row = await read();
  if (!row || (row.login !== null && row.login !== login)) throw denied();
  if (row.subject === null) {
    await db.prepare(`UPDATE OR IGNORE workspace_users SET login=?, issuer=?, subject=?
      WHERE id=? AND active=1 AND subject IS NULL AND (login IS NULL OR login=?)`)
      .bind(login, issuer, subject, row.id, login).run();
    row = await read();
  }
  if (!row || row.login !== login || row.issuer !== issuer || row.subject !== subject) throw denied();
  let assigned = new Set<string>(JSON.parse(row.addresses));
  if (owner && pools.owner.some((address) => !assigned.has(address))) {
    await reserveOwnerAddresses(db, pools.owner);
    const refreshed = await read();
    if (!refreshed) throw denied();
    assigned = new Set<string>(JSON.parse(refreshed.addresses));
    if (pools.owner.some((address) => !assigned.has(address))) throw denied();
  }
  const addresses = owner ? pools.owner : pools.members.filter((address) => assigned.has(address));
  if (!addresses.length) throw denied();
  return { id: row.id, login, revision: row.revision, addresses };
}

// Use the SMTP envelope recipient only. Never infer ownership from MIME
// headers or default an unassigned/suspended member's address to the owner.
export async function recipientAccount(env: Env, address: string) {
  const pools = addressPools(env);
  const owner = pools.owner.includes(address);
  if (!owner && !pools.members.includes(address)) return null;
  const read = () => env.MAIL_DB.prepare(`SELECT u.id, u.revision, u.active FROM mailboxes m
    JOIN workspace_users u ON u.id=m.user_id WHERE m.address=?`)
    .bind(address).first<{ id: string; revision: number; active: number }>();
  let row = await read();
  if (owner && !row) {
    // Email can arrive before the first browser sign-in.
    await reserveOwnerAddresses(env.MAIL_DB, [address]);
    row = await read();
  }
  return row?.active && (row.id === OWNER) === owner ? row : null;
}
