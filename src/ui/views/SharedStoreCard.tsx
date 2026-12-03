import { useEffect, useState } from "preact/hooks";
import { sharedStore, type StoreStatus } from "../../io/sharedStore.ts";

// Setup card: connect this browser to the shared event store so every machine
// sees the same events, results, and registration details.
export function SharedStoreCard() {
  const [status, setStatus] = useState<StoreStatus>(sharedStore.getStatus());
  const [connected, setConnected] = useState(sharedStore.connected);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => sharedStore.onStatus((s) => {
    setStatus(s);
    setConnected(sharedStore.connected);
  }), []);

  async function connect() {
    setBusy(true);
    setErr("");
    try {
      await sharedStore.connect(pass);
      setPass("");
      setConnected(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not connect.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="card premium">
      <p class="section-title">Shared data (any machine)</p>
      {connected ? (
        <>
          <p class={`store-status ${status.state}`}>{status.message}</p>
          {status.at && <p class="note">Last synced {new Date(status.at).toLocaleTimeString()}.</p>}
          <p class="note">
            Every save in this browser uploads within a few seconds, and changes made on other machines show up
            here within a minute. Removing an event removes it everywhere.
          </p>
          <div class="toolbar">
            <button class="btn" disabled={status.state === "syncing"} onClick={() => void sharedStore.syncNow()}>
              Sync now
            </button>
            <button
              class="btn"
              onClick={() => {
                if (confirm("Disconnect this browser from the shared data? Events already here stay; they just stop syncing.")) {
                  sharedStore.disconnect();
                  setConnected(false);
                }
              }}
            >
              Disconnect this browser
            </button>
          </div>
        </>
      ) : (
        <>
          <p class="note">
            Right now events live only in this browser. Enter the store passphrase (the HNIB_STORE_KEY secret set in
            GitHub) to share events, results, and imported registration details with every machine that has it. This
            browser's events upload; events already shared download.
          </p>
          <div class="toolbar">
            <input
              type="password"
              autocomplete="current-password"
              placeholder="Store passphrase"
              value={pass}
              onInput={(e) => setPass((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && pass && !busy) void connect();
              }}
            />
            <button class="btn primary" disabled={!pass || busy} onClick={() => void connect()}>
              {busy ? "Connecting..." : "Connect"}
            </button>
          </div>
          {err && <p class="warn">{err}</p>}
        </>
      )}
    </div>
  );
}
