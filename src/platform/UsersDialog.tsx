import { useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw, UserPlus, X } from "lucide-react";
import type { Directory, Member } from "../../shared/users";
import { api, jsonRequest } from "../api";

const endpoint = "/api/admin/users";

export default function UsersDialog({ close }: { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [directory, setDirectory] = useState<Directory>();
  const [login, setLogin] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((v) => v + 1);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    api<Directory>(endpoint, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setDirectory(result);
      setSelected((values) => values.filter((value) => result.available.includes(value)));
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [revision]);

  async function update(path: string, init: RequestInit, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(endpoint + path, init);
      if (!path) { setSelected([]); setLogin(""); }
      setNotice(message);
      refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (busy || !selected.length || !window.confirm(
      `Permanently reserve ${selected.join(", ")} for ${login}? Only this user will receive new mail at these addresses.`,
    )) return;
    void update("", jsonRequest("POST", { login, addresses: selected }),
      `User added. Allow ${login} in Cloudflare Access and connect the selected Email Routing addresses to this Worker.`);
  }

  function toggle(member: Member) {
    if (member.active && !window.confirm(`Suspend ${member.login}? Sign-in, incoming mail and queued sends will stop. Existing data and addresses will stay reserved.`)) return;
    void update(`/${member.id}`, jsonRequest("PATCH", { active: !member.active, revision: member.revision }),
      member.active ? "User suspended. Remove their Cloudflare Access permission as well." : "User reactivated. Check their Cloudflare Access permission.");
  }

  return <dialog ref={dialog} className="users-dialog" aria-labelledby="users-title" onCancel={close}>
    <header>
      <h2 id="users-title">Manage users</h2>
      <button className="icon-button" aria-label="Refresh users" disabled={busy} onClick={refresh}><RefreshCw size={17} /></button>
      <button className="icon-button" aria-label="Close user management" onClick={close}><X size={19} /></button>
    </header>
    <p>Each person gets a private inbox, calendar and Drive. Only the assigned user can open their content here.</p>
    {error && <div role="alert" className="inline-error">{error}</div>}
    {notice && <p role="status" className="users-notice">{notice}</p>}
    {!directory && busy && <p>Loading users…</p>}
    {directory && <>
      {directory.available.length ? <form onSubmit={add}>
        <label htmlFor="member-login">Cloudflare Access login</label>
        <input type="email" autoComplete="off" id="member-login" maxLength={254} required value={login}
          onChange={(event) => setLogin(event.target.value)} disabled={busy} placeholder="person@example.net" />
        <small>Use an independent email outside your hosted domains. Confirm the person controls it before granting access.</small>
        <fieldset disabled={busy}>
          <legend>Private mailbox addresses</legend>
          <div>{directory.available.map((address) => <label key={address}>
            <input type="checkbox" checked={selected.includes(address)} disabled={selected.length >= 30 && !selected.includes(address)}
              onChange={(event) => setSelected(event.target.checked ? [...selected, address] : selected.filter((a) => a !== address))} />
            {address}
          </label>)}</div>
        </fieldset>
        <button className="primary-button" disabled={busy || !selected.length || !login.trim()}><UserPlus size={16} />Add user</button>
      </form> : <p className="users-notice">No unassigned addresses. Add new addresses to <code>MEMBER_ADDRESSES</code> in the private Worker configuration and redeploy. Keep owner addresses separate.</p>}
      <h3>Members ({directory.users.length})</h3>
      {directory.users.length === 0 && <p>Only your owner account has access.</p>}
      <ul>{directory.users.map((user) => <li key={user.id}>
        <div><strong>{user.login}</strong><span>{user.addresses.join(", ")}</span>
          <small>{!user.active ? "Suspended" : user.joined ? "Active" : "Awaiting first sign-in"}</small></div>
        <button className="secondary-button" onClick={() => toggle(user)} disabled={busy}
          aria-label={`${user.active ? "Suspend" : "Reactivate"} ${user.login}`}>{user.active ? "Suspend" : "Reactivate"}</button>
      </li>)}</ul>
    </>}
  </dialog>;
}
