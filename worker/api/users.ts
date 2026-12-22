import type { Directory, Member } from "../../shared/users";
import { OWNER, addressPools, independentLogin } from "../accounts";
import { HttpError, json, readJson } from "../security";
import type { Account, Env } from "../types";
import { normalizeEmail } from "../validation";

const endpoint = "/api/admin/users";

async function directory(env: Env): Promise<Directory> {
  const { results } = await env.MAIL_DB.prepare(`SELECT id,login,active,revision,subject IS NOT NULL AS joined,
      (SELECT json_group_array(address) FROM mailboxes WHERE user_id=u.id) AS addresses
    FROM workspace_users u ORDER BY login`)
    .all<Omit<Member, "active" | "joined" | "addresses"> & { active: number; joined: number; addresses: string }>();
  const reserved = new Set<string>();
  const users: Member[] = [];
  for (const row of results) {
    const addresses: string[] = JSON.parse(row.addresses);
    for (const address of addresses) reserved.add(address);
    if (row.id !== OWNER) users.push({ ...row, addresses, active: !!row.active, joined: !!row.joined });
  }
  return { users, available: addressPools(env).members.filter((address) => !reserved.has(address)) };
}

export async function handleUsers(request: Request, env: Env, account: Account) {
  if (account.id !== OWNER) throw new HttpError(403, "Only the workspace owner can manage users.");
  const { pathname } = new URL(request.url);
  const db = env.MAIL_DB;
  if (pathname === endpoint && request.method === "GET") return json(await directory(env));
  if (pathname === endpoint && request.method === "POST") {
    const input = await readJson<Record<string, unknown>>(request, 16384);
    if (!input || typeof input.login !== "string" || Object.keys(input).some((k) => !["login", "addresses"].includes(k)) ||
        !Array.isArray(input.addresses) || !input.addresses.length || input.addresses.length > 30) {
      throw new HttpError(400, "Provide a login and select 1–30 private addresses.");
    }
    const login = normalizeEmail(input.login.trim());
    if (login.includes("*") || !independentLogin(env, login)) {
      throw new HttpError(400, "Use an independent login outside the hosted domains and separate from the owner and safety copy.");
    }
    const addresses = input.addresses.map(normalizeEmail);
    const pool = addressPools(env).members;
    if (addresses.some((address) => !pool.includes(address)) || new Set(addresses).size !== addresses.length) {
      throw new HttpError(400, "Select distinct addresses from the member list.");
    }
    const id = crypto.randomUUID();
    try {
      // D1 batches are transactional: a competing assignment or duplicate
      // login rolls back the account and every address in this request.
      await db.batch([
        db.prepare("INSERT INTO workspace_users (id,login) VALUES (?,?)").bind(id, login),
        db.prepare("INSERT INTO mailboxes (address,user_id) SELECT value,? FROM json_each(?)")
          .bind(id, JSON.stringify(addresses)),
      ]);
    } catch (error) {
      if (/unique constraint/i.test(String(error))) throw new HttpError(409, "That login or address is already reserved. Refresh the list.");
      throw error;
    }
    return json({ id }, 201);
  }
  const match = pathname.match(/^\/api\/admin\/users\/([0-9a-f-]{36})$/);
  if (match && request.method === "PATCH") {
    const input = await readJson<Record<string, unknown>>(request, 1024);
    if (typeof input?.active !== "boolean" || !Number.isSafeInteger(input.revision) || Object.keys(input).length !== 2) {
      throw new HttpError(400, "Provide the current revision and account status.");
    }
    const result = await db.prepare(`UPDATE workspace_users SET active=?, revision=revision+1
      WHERE id=? AND id<>'owner' AND revision=? AND active<>?`)
      .bind(Number(input.active), match[1], input.revision, Number(input.active)).run();
    if (!result.meta.changes) throw new HttpError(409, "The account changed. Refresh the list.");
    return json({ ok: true });
  }
  throw new HttpError(404, "User management route not found.");
}
