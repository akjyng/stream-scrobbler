/** The review page: plays to review, providers, and settings (SPEC §8). */
import { render } from "preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { api, LIST_LIMIT, type AppSettings, type KeyService, type LastfmStatus, type Play, type PlayEdit, type ProviderInfo, type ScrobbleRun, type Status } from "./api.js";
import { formatClock, formatDuration, fromLocalInput, parseDuration, toLocalInput } from "./lib/format.js";
import { groupByStream, type PlayGroup } from "./lib/group.js";
import { limitText } from "./lib/limit.js";
import { formErrors, formUpdate, toFormModel, type FormControl, type FormValue } from "./lib/provider-form.js";

const POLL_MS = 5000;

function usePoll<T>(load: () => Promise<T>, deps: unknown[], paused = false): { data: T | undefined; error: string | undefined; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => {
    setTick((t) => t + 1);
  }, []);
  useEffect(() => {
    let alive = true;
    const run = () => {
      load().then(
        (d) => {
          if (alive) {
            setData(d);
            setError(undefined);
          }
        },
        (e: unknown) => {
          if (alive) setError(e instanceof Error ? e.message : String(e));
        },
      );
    };
    run();
    const timer = paused ? undefined : setInterval(run, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [...deps, tick, paused]);
  return { data, error, reload };
}

// ---------- status ----------

function StatusBar() {
  const { data, error } = usePoll<Status>(api.status, []);
  if (error) return <p class="status bad" role="status">Can't reach the app: {error}</p>;
  if (!data) return <p class="status">Connecting…</p>;
  const p = data.provider;
  const text =
    p.active === null
      ? "No recognition provider is active. Choose one under Providers."
      : p.state === "paused" && p.pause
        ? `${p.active}: paused (${p.pause.reason}) ${p.pause.message}${p.pause.until === null ? "" : `, until ${new Date(p.pause.until).toLocaleTimeString()}`}`
        : p.state === "misconfigured"
          ? `${p.active}: needs settings (${(p.problems ?? []).map((x) => `${x.key}: ${x.message}`).join(", ")})`
          : `${p.active}: ${p.state}`;
  return (
    <>
      <p class={`status ${p.state === "ready" && !p.limit ? "ok" : "warn"}`} role="status">
        Provider {text}
      </p>
      {p.active !== null && p.limit && (
        <p class={`status ${p.limit.until === null ? "warn" : "bad"}`} role="status">
          {limitText(p.active, p.limit, (ms) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }))}
        </p>
      )}
    </>
  );
}

// ---------- plays ----------

const FILTERS: { id: string; label: string }[] = [
  { id: "pending", label: "To review" },
  { id: "unconfirmed", label: "Unconfirmed" },
  { id: "approved", label: "Approved" },
  { id: "scrobbled", label: "Scrobbled" },
  { id: "rejected", label: "Rejected" },
  { id: "failed", label: "Failed" },
  { id: "deleted", label: "Deleted" },
  { id: "all", label: "All" },
];

/** The list named in the address (…/#approved), so the tray menu can open the page on it. */
function filterFromHash(): string | undefined {
  const id = window.location.hash.slice(1);
  return FILTERS.some((f) => f.id === id) ? id : undefined;
}

const SEARCH_DELAY_MS = 200;

function PlaysView() {
  const [filter, setFilter] = useState(filterFromHash() ?? "pending");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const [editing, setEditing] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [undo, setUndo] = useState<string[]>();
  const { data, error, reload } = usePoll(() => api.plays(filter, search), [filter, search], editing !== undefined);

  const { data: settings } = usePoll(api.settings, [], true);
  const show: Display = { channel: settings?.showChannel !== false, vodNote: settings?.showVodNote !== false, streamDetails: settings?.showStreamDetails !== false, artwork: settings?.showArtwork !== false, canScrobble: settings?.showCanScrobble !== false };

  const act = (fn: () => Promise<unknown>, done?: string) => {
    fn().then(
      () => {
        setMessage(done);
        setUndo(undefined);
        reload();
      },
      (e: unknown) => {
        setUndo(undefined);
        setMessage(`Failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  const list = (plays: Play[], display: Display) => (
    <ul class="plays">
      {plays.map((p) =>
        editing === p.id ? (
          <EditForm
            key={p.id}
            play={p}
            onCancel={() => setEditing(undefined)}
            onSave={(edit) => {
              act(() => api.edit(p.id, edit), "Saved.");
              setEditing(undefined);
            }}
          />
        ) : (
          <PlayRow key={p.id} play={p} show={display} onEdit={() => setEditing(p.id)} act={act} />
        ),
      )}
    </ul>
  );

  const ready = filter === "pending" ? (data ?? []).filter((p) => p.confirmed && p.eligibility.eligible && !p.duplicate) : [];
  const approveAll = () => {
    api.approveAll(ready.map((p) => p.id)).then(
      ({ changed }) => {
        setMessage(`${String(changed.length)} ${changed.length === 1 ? "song" : "songs"} approved.`);
        setUndo(changed.length > 0 ? changed : undefined);
        reload();
      },
      (e: unknown) => {
        setUndo(undefined);
        setMessage(`Failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  return (
    <section aria-label="Plays">
      <nav class="filters" aria-label="Filter plays">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            class={filter === f.id ? "selected" : ""}
            aria-pressed={filter === f.id}
            onClick={() => {
              setFilter(f.id);
              setEditing(undefined);
            }}
          >
            {f.label}
          </button>
        ))}
      </nav>
      <input
        type="search"
        class="search"
        aria-label="Search songs"
        placeholder="Search artist, title, album or channel"
        value={typed}
        disabled={editing !== undefined}
        onInput={(e) => setTyped(e.currentTarget.value)}
      />
      {message !== undefined && (
        <p class="message" role="status">
          {message}{" "}
          {undo !== undefined && (
            <>
              <button type="button" class="link" onClick={() => act(() => api.unapproveAll(undo), "Moved back to review.")}>
                undo
              </button>{" "}
            </>
          )}
          <button type="button" class="link" onClick={() => setMessage(undefined)}>
            dismiss
          </button>
        </p>
      )}
      {ready.length > 0 && (
        <p class="bulk">
          <button type="button" class="primary" disabled={editing !== undefined} onClick={approveAll}>
            Approve all ({ready.length})
          </button>{" "}
          <span class="muted">Confirmed songs that can be scrobbled, without possible duplicates.</span>
        </p>
      )}
      {filter === "approved" && <ScrobbleBar onDone={reload} />}
      {error !== undefined && <p class="bad">Couldn't load plays: {error}</p>}
      {data?.length === 0 && <p class="empty">{search === "" ? "Nothing here." : "No songs match. Other lists may have some: try All."}</p>}
      {data && (settings?.groupByStream === false ? list(data, show) : groupByStream(data).map((g) => (
        <section class="group" key={g.key} aria-label={groupTitle(g, show.channel)}>
          <h2>
            {groupTitle(g, show.channel)} <small>{g.plays.length === 1 ? "1 song" : `${String(g.plays.length)} songs`}</small>
          </h2>
          {list(g.plays, { ...show, channel: false })}
        </section>
      )))}
      {data && data.length >= LIST_LIMIT && <p class="muted">Showing the newest {LIST_LIMIT} songs. Search to find older ones.</p>}
    </section>
  );
}

/** For example "chan · 16 December 2026, live from 20:03". */
function groupTitle(g: PlayGroup<Play>, showChannel: boolean): string {
  const day = new Date(g.day).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  const from = g.startedAt === undefined ? "" : `, live from ${new Date(g.startedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  return `${showChannel && g.channel !== null ? `${g.channel} · ` : ""}${day}${from}`;
}

/** Which optional parts of a play to show (Settings → Display). */
interface Display {
  channel: boolean;
  vodNote: boolean;
  streamDetails: boolean;
  artwork: boolean;
  canScrobble: boolean;
}

function Cover({ url }: { url: string | null | undefined }) {
  const [broken, setBroken] = useState<string>();
  if (typeof url === "string" && url !== broken) {
    return <img class="cover" src={url} alt="" width={64} height={64} loading="lazy" onError={() => setBroken(url)} />;
  }
  return (
    <div class="cover none" aria-hidden="true">
      ♪
    </div>
  );
}

function PlayRow({ play: p, show, onEdit, act }: { play: Play; show: Display; onEdit: () => void; act: (fn: () => Promise<unknown>, done?: string) => void }) {
  const start = new Date(p.estimatedStart);
  const edited = (field: string) => (p.edited.includes(field) ? "edited" : "");
  return (
    <li class={`play ${p.reviewStatus}${show.artwork ? "" : " no-cover"}`} aria-label={`${p.artist} – ${p.title}`}>
      {show.artwork && <Cover url={p.artworkUrl} />}
      <div class="what">
        <div class="title">
          <strong class={edited("title")}>{p.title}</strong>
        </div>
        <div>
          <span class={edited("artist")}>{p.artist}</span>
          {p.album !== null && p.album !== "" && (
            <span class="muted">
              {" "}
              · <span class={edited("album")}>{p.album}</span>
            </span>
          )}
        </div>
        <div class="meta">
          {show.channel && p.channel !== null && <span class="channel">{p.channel}{show.streamDetails && " · "}</span>}
          {show.streamDetails && p.streamElapsedSec !== null && <span title="Time into the broadcast">at {formatClock(p.streamElapsedSec)} · </span>}
          {show.streamDetails && <Vod play={p} showNote={show.vodNote} act={act} />}
        </div>
        {p.reviewStatus === "scrobbled" ? (
          <div class="eligibility ok">Scrobbled{p.scrobbledAt !== null && ` ${new Date(p.scrobbledAt).toLocaleString()}`}</div>
        ) : (
          (show.canScrobble || !p.eligibility.eligible) && (
            <div class={`eligibility ${p.eligibility.eligible ? "ok" : "warn"}`}>
              {p.eligibility.eligible ? "Can scrobble" : "Won't scrobble"}: {p.eligibility.reason}
            </div>
          )
        )}
        <div class="meta">
          {p.durationSec !== null ? <span class={edited("durationSec")}>{formatDuration(p.durationSec)}</span> : <span>length unknown</span>}
          <span> · heard {formatDuration(p.playedSec)}</span>
          <span> · {p.confirmations} {p.confirmations === 1 ? "match" : "matches"}</span>
          {!p.confirmed && <span class="badge warn"> unconfirmed</span>}
          {p.edited.length > 0 && (
            <span class="badge" title={`Detected: ${p.detected.artist} – ${p.detected.title}`}>
              {" "}
              edited
            </span>
          )}
        </div>
        {p.duplicate && p.reviewStatus !== "scrobbled" && !p.deleted && (
          <div class="note warn">
            Possible duplicate: the same song is also listed at {new Date(p.duplicate.estimatedStart).toLocaleTimeString()} ({p.duplicate.reviewStatus === "pending" ? "to review" : p.duplicate.reviewStatus}).
          </div>
        )}
        {p.reviewNote !== null && <div class={`note ${p.reviewStatus === "approved" ? "warn" : "bad"}`}>{p.reviewNote}</div>}
      </div>
      <div class="when" title={`${start.toISOString().replace("T", " ").slice(0, 19)} UTC${p.startApproximate ? " (approximate)" : ""}`}>
        <span class={edited("estimatedStart")}>{start.toLocaleTimeString()}</span>
        <small>{start.toLocaleDateString()}</small>
      </div>
      <div class="actions">
        {p.deleted ? (
          <button type="button" onClick={() => act(() => api.restore(p.id), "Restored.")}>
            Restore
          </button>
        ) : (
          <>
            {p.reviewStatus === "approved" || p.reviewStatus === "rejected" ? (
              <button type="button" onClick={() => act(() => api.unapprove(p.id), "Moved back to review.")}>
                Unapprove
              </button>
            ) : p.reviewStatus !== "scrobbled" ? (
              <button type="button" class="primary" onClick={() => act(() => api.approve(p.id), "Approved.")}>
                Approve
              </button>
            ) : null}
            <button type="button" onClick={onEdit}>
              Edit
            </button>
            <button type="button" class="danger" onClick={() => act(() => api.remove(p.id), "Deleted. Find it under Deleted to restore it.")}>
              Delete
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function Vod({ play: p, showNote, act }: { play: Play; showNote: boolean; act: (fn: () => Promise<unknown>, done?: string) => void }) {
  if (p.vod === null) return <span class="muted">no stream data</span>;
  const recheck = (
    <button type="button" class="link" onClick={() => act(() => api.recheckVod(p.id), "VOD checked.")}>
      recheck
    </button>
  );
  if (p.vod.status === "found") {
    return (
      <span>
        <a href={p.vod.url} title={p.vod.note} target="_blank" rel="noreferrer noopener">
          VOD at {formatClock(p.vod.timestampSec)}
        </a>
        {p.vodOffsetAdjustSec !== 0 && <span> ({p.vodOffsetAdjustSec > 0 ? "+" : ""}{p.vodOffsetAdjustSec} s)</span>}
        {showNote && (
          <span class="muted" title={p.vod.note}>
            {" "}
            ⓘ music may be silent
          </span>
        )}{" "}
        · {recheck}
      </span>
    );
  }
  return (
    <span class="muted">
      {p.vod.status === "pending" ? "looking for the VOD…" : "no VOD available"} · {recheck}
    </span>
  );
}

function EditForm({ play: p, onSave, onCancel }: { play: Play; onSave: (edit: PlayEdit) => void; onCancel: () => void }) {
  const [artist, setArtist] = useState(p.artist);
  const [title, setTitle] = useState(p.title);
  const [album, setAlbum] = useState(p.album ?? "");
  const [duration, setDuration] = useState(p.durationSec === null ? "" : formatDuration(p.durationSec));
  const [start, setStart] = useState(toLocalInput(p.estimatedStart));
  const [vodAdjust, setVodAdjust] = useState(String(p.vodOffsetAdjustSec));
  const [error, setError] = useState<string>();

  const submit = (e: Event) => {
    e.preventDefault();
    const durationSec = duration.trim() === "" ? null : parseDuration(duration);
    const startMs = fromLocalInput(start);
    const adjust = Number(vodAdjust);
    const problem =
      artist.trim() === "" || title.trim() === ""
        ? "Artist and title are required."
        : durationSec === undefined
          ? "Length must look like 3:25 (or be empty if unknown)."
          : startMs === undefined
            ? "Start time is not a valid date and time."
            : !Number.isFinite(adjust)
              ? "VOD offset must be a number of seconds."
              : undefined;
    if (problem !== undefined || durationSec === undefined || startMs === undefined) {
      setError(problem);
      return;
    }
    const edit: PlayEdit = {};
    if (artist.trim() !== p.artist) edit.artist = artist.trim();
    if (title.trim() !== p.title) edit.title = title.trim();
    if (album.trim() !== (p.album ?? "")) edit.album = album.trim() === "" ? null : album.trim();
    if (durationSec !== p.durationSec && !(durationSec !== null && p.durationSec !== null && Math.floor(p.durationSec) === durationSec)) edit.durationSec = durationSec;
    if (Math.abs(startMs - p.estimatedStart) >= 1000) edit.estimatedStart = startMs;
    if (adjust !== p.vodOffsetAdjustSec) edit.vodOffsetAdjustSec = adjust;
    onSave(edit);
  };

  return (
    <li class="play editing">
      <form noValidate onSubmit={submit} aria-label={`Edit ${p.artist} – ${p.title}`}>
        <div class="grid">
          <label>
            Artist <input value={artist} onInput={(e) => setArtist(e.currentTarget.value)} required />
          </label>
          <label>
            Title <input value={title} onInput={(e) => setTitle(e.currentTarget.value)} required />
          </label>
          <label>
            Album <input value={album} onInput={(e) => setAlbum(e.currentTarget.value)} />
          </label>
          <label>
            Length (m:ss) <input value={duration} onInput={(e) => setDuration(e.currentTarget.value)} placeholder="unknown" />
          </label>
          <label>
            Started at (your local time) <input type="datetime-local" step={1} value={start} onInput={(e) => setStart(e.currentTarget.value)} />
          </label>
          <label>
            VOD link offset (seconds) <input type="number" step={1} value={vodAdjust} onInput={(e) => setVodAdjust(e.currentTarget.value)} />
          </label>
        </div>
        {p.edited.length > 0 && (
          <p class="muted">
            Detected: {p.detected.artist} – {p.detected.title}
            {p.detected.album !== null ? ` · ${p.detected.album}` : ""} ·{" "}
            <button type="button" class="link" onClick={() => onSave({ revert: p.edited })}>
              undo all edits
            </button>
          </p>
        )}
        {error !== undefined && (
          <p class="bad" role="alert">
            {error}
          </p>
        )}
        <div class="actions">
          <button type="submit" class="primary">
            Save
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </li>
  );
}

function runSummary(r: ScrobbleRun): string {
  if (r.error !== undefined) return r.error;
  if (r.sent === 0 && r.skipped.length === 0) return "Nothing to scrobble.";
  const parts = [`${String(r.scrobbled)} scrobbled`];
  if (r.rejected > 0) parts.push(`${String(r.rejected)} rejected by Last.fm`);
  if (r.failed > 0) parts.push(`${String(r.failed)} failed`);
  if (r.waiting > 0) parts.push(`${String(r.waiting)} waiting (Last.fm's daily limit)`);
  if (r.skipped.length > 0) parts.push(`${String(r.skipped.length)} not eligible yet`);
  return `${parts.join(", ")}.`;
}

function ScrobbleBar({ onDone }: { onDone: () => void }) {
  const { data } = usePoll<LastfmStatus>(api.lastfm, [], true);
  const { data: settings } = usePoll(api.settings, [], true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>();
  if (!data) return null;
  if (!data.configured) return <p class="muted">Last.fm isn't set up yet: add its API key under Settings.</p>;
  if (!data.connected) {
    return <p class="warn">{data.needsReconnect ? "Last.fm stopped accepting the stored sign-in." : "Not connected to Last.fm."} Connect under Settings.</p>;
  }
  const run = () => {
    setBusy(true);
    api.scrobble().then(
      (r) => {
        setResult(runSummary(r));
        setBusy(false);
        onDone();
      },
      (e: unknown) => {
        setResult(`Failed: ${e instanceof Error ? e.message : String(e)}`);
        setBusy(false);
      },
    );
  };
  return (
    <div class="scrobble-bar">
      <button type="button" class="primary" disabled={busy} onClick={run}>
        {busy ? "Scrobbling…" : settings?.autoScrobble === true ? "Scrobble now" : "Scrobble approved"}
      </button>{" "}
      <span class="muted">as {data.user}. {settings?.autoScrobble === true ? "Songs here are sent automatically, about a minute after you approve them and once they finish." : "Each play is sent once, timed at its estimated start."}</span>
      {result !== undefined && (
        <p class="message" role="status">
          {result}
        </p>
      )}
    </div>
  );
}

const KEY_FORMS: Record<KeyService, { name: string; id: string; secret: string; url: string; steps: string }> = {
  lastfm: {
    name: "Last.fm",
    id: "API key",
    secret: "Shared secret",
    url: "https://www.last.fm/api/account/create",
    steps: "Any application name will do, and the callback URL can stay empty. Then copy the two values it shows here.",
  },
  twitch: {
    name: "Twitch",
    id: "Client ID",
    secret: "Client secret",
    url: "https://dev.twitch.tv/console/apps/create",
    steps: "Use any name, the redirect URL http://localhost, any category, and client type Confidential. Then open it with Manage, copy the Client ID, and click New Secret.",
  },
};

/** API keys of the app itself. Open when there are none; saved keys are never shown. */
function KeysForm({ service, onSaved }: { service: KeyService; onSaved?: () => void }) {
  const f = KEY_FORMS[service];
  const { data, reload } = usePoll(api.keys, [], true);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean }>();
  if (!data) return null;
  const { source } = data[service];
  if (source === "env") return <p class="muted">The {f.name} keys come from the .env file. To change them, edit that file and restart the app.</p>;

  const run = (action: Promise<{ note?: string }>, done: string) => {
    setBusy(true);
    action.then(
      (r) => {
        setMessage({ text: r.note ?? done, bad: false });
        setId("");
        setSecret("");
        setOpen(false);
        setBusy(false);
        reload();
        onSaved?.();
      },
      (e: unknown) => {
        setMessage({ text: e instanceof Error ? e.message : String(e), bad: true });
        setBusy(false);
      },
    );
  };
  return (
    <>
      {source === "stored" && !open ? (
        <div class="actions">
          <button type="button" onClick={() => setOpen(true)}>
            Change {f.name} keys
          </button>
          <button type="button" class="danger" disabled={busy} onClick={() => run(api.clearKeys(service), "Keys removed.")}>
            Remove {f.name} keys
          </button>
        </div>
      ) : (
        <form
          class="keys"
          aria-label={`${f.name} keys`}
          onSubmit={(e) => {
            e.preventDefault();
            run(api.saveKeys(service, { id, secret }), "Keys saved and accepted.");
          }}
        >
          <p>
            <a href={f.url} target="_blank" rel="noreferrer noopener">
              Create a {f.name} application
            </a>
            . <span class="muted">{f.steps}</span>
          </p>
          <label>
            {f.id} <input value={id} autoComplete="off" spellcheck={false} required onInput={(e) => setId(e.currentTarget.value)} />
          </label>
          <label>
            {f.secret} <input type="password" value={secret} autoComplete="off" required onInput={(e) => setSecret(e.currentTarget.value)} />
          </label>
          <div class="actions">
            <button type="submit" class="primary" disabled={busy}>
              {busy ? "Checking…" : `Save ${f.name} keys`}
            </button>
            {open && (
              <button type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {message !== undefined && (
        <p class={message.bad ? "bad" : "message"} role={message.bad ? "alert" : "status"}>
          {message.text}
        </p>
      )}
    </>
  );
}

function TwitchSection() {
  return (
    <section class="settings" aria-label="Twitch">
      <h2>Twitch</h2>
      <p class="muted">Twitch keys are optional. With them, the app finds when each stream started and its VOD.</p>
      <Switches items={STREAM_DETAILS} />
      <KeysForm service="twitch" />
    </section>
  );
}

function LastfmSection() {
  const { data, error, reload } = usePoll<LastfmStatus>(api.lastfm, []);
  const [message, setMessage] = useState<string>();
  const [link, setLink] = useState<string>();
  if (error !== undefined) return <p class="bad">Couldn't load the Last.fm status: {error}</p>;
  if (!data) return null;
  const connect = () => {
    api.lastfmConnect().then(
      ({ url }) => {
        // Not "noopener": that makes window.open return null, hiding whether it opened.
        const opened = window.open(url, "_blank");
        if (opened) opened.opener = null;
        setLink(url);
        setMessage(opened ? "Approve access in the Last.fm tab, then come back here." : "Open the Last.fm page below and approve access.");
      },
      (e: unknown) => setMessage(`Failed: ${e instanceof Error ? e.message : String(e)}`),
    );
  };
  return (
    <section class="settings" aria-label="Last.fm">
      <h2>Last.fm</h2>
      {!data.configured ? (
        <p class="muted">Scrobbling needs a free Last.fm API key.</p>
      ) : data.connected ? (
        <p>
          Connected as <strong>{data.user}</strong>.{" "}
          <button
            type="button"
            onClick={() => {
              api.lastfmDisconnect().then(reload, () => undefined);
            }}
          >
            Disconnect
          </button>
        </p>
      ) : (
        <p>
          {data.needsReconnect ? "Last.fm stopped accepting the stored sign-in. " : "Not connected. "}
          <button type="button" class="primary" onClick={connect}>
            Connect Last.fm
          </button>
        </p>
      )}
      <KeysForm service="lastfm" onSaved={reload} />
      {data.configured && <Switches items={AUTO_SCROBBLE} />}
      {data.blockedUntil !== null && <p class="warn">Waiting after a Last.fm error until {new Date(data.blockedUntil).toLocaleTimeString()}.</p>}
      {data.lastRun && <p class="muted">Last scrobble ({new Date(data.lastRun.at).toLocaleString()}): {runSummary(data.lastRun)}</p>}
      {message !== undefined && (
        <p class="message" role="status">
          {message}
          {link !== undefined && (
            <>
              {" "}
              <a href={link} target="_blank" rel="noreferrer noopener">
                Last.fm sign-in page
              </a>
            </>
          )}
        </p>
      )}
    </section>
  );
}

// ---------- providers ----------

function ProvidersView() {
  const { data, error, reload } = usePoll(api.providers, [], true);
  const [message, setMessage] = useState<string>();
  const run = (fn: () => Promise<unknown>, done: string) => {
    fn().then(
      () => {
        setMessage(done);
        reload();
      },
      (e: unknown) => {
        setMessage(`Failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };
  const test = () => {
    setMessage("Testing (one request)…");
    api.testProvider().then(
      (r) => {
        if (r.kind === "skipped") setMessage(`Not sent: ${r.reason ?? ""} ${r.detail ?? ""}`);
        else if (r.result?.kind === "error") setMessage(`Provider answered with an error: ${r.result.reason ?? ""}: ${r.result.message ?? ""}`);
        else setMessage(`Provider reachable: it answered "${r.result?.kind ?? "?"}" to a silent clip.`);
        reload();
      },
      (e: unknown) => {
        setMessage(`Failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  return (
    <section aria-label="Providers">
      <p class="muted">
        Only one provider is active at a time. Built-in providers come with the app; others can be installed below.
      </p>
      {message !== undefined && (
        <p class="message" role="status">
          {message}
        </p>
      )}
      {error !== undefined && <p class="bad">Couldn't load providers: {error}</p>}
      {data?.map((p) => (
        <article key={p.packageName} class="provider" aria-label={p.manifest?.name ?? p.packageName}>
          <header>
            <h3>
              {p.manifest?.name ?? p.packageName} {p.active && <span class="badge ok">active</span>}{" "}
              {p.source === "bundled" && <span class="badge">built in</span>}{" "}
              {p.manifest && !p.manifest.official && <span class="badge warn">unofficial</span>}
            </h3>
            <small>
              {p.packageName}
              {p.manifest && ` · v${p.manifest.version} · API ${String(p.manifest.apiVersion)}`}
            </small>
          </header>
          {p.status === "failed" ? (
            <p class="bad">Not loaded: {p.error}</p>
          ) : (
            p.manifest && (
              <>
                <p>{p.manifest.description}</p>
                <p class="muted">
                  {p.manifest.limits.billing === "per-request" ? "Billed per request" : p.manifest.limits.billing === "quota" ? "Has a quota" : "Free"} · at most one
                  clip every {p.manifest.limits.minIntervalSec} s · used {p.usage?.today ?? 0} today ({p.usage?.total ?? 0} total)
                  {p.manifest.capabilities.songOffset ? "" : " · no song position (start times are approximate)"}
                </p>
                <div class="actions">
                  {p.active ? (
                    <>
                      <button type="button" onClick={test}>
                        Test (uses one request)
                      </button>
                      <button type="button" onClick={() => run(() => api.setActive(null), "No provider is active now.")}>
                        Deactivate
                      </button>
                    </>
                  ) : (
                    <button type="button" class="primary" onClick={() => run(() => api.setActive(p.manifest?.id ?? null), `${p.manifest?.name ?? ""} is now active.`)}>
                      Use this provider
                    </button>
                  )}
                </div>
                {p.manifest.settings.length > 0 && (
                  <ProviderSettingsForm provider={p} onSaved={() => run(() => Promise.resolve(), "Settings saved.")} />
                )}
              </>
            )
          )}
        </article>
      ))}
      <AvailableProviders onInstalled={reload} />
    </section>
  );
}

function AvailableProviders({ onInstalled }: { onInstalled: () => void }) {
  const { data, reload } = usePoll(api.availableProviders, [], true);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<string>();
  const notInstalled = data?.filter((a) => !a.installed) ?? [];

  const install = (a: { package: string; name?: string }) => {
    const label = a.name ?? a.package;
    const ok = window.confirm(
      `Install ${label}?\n\nA provider runs inside the app with the same access as the app itself, including your stored keys and Last.fm sign-in. Only install providers you trust.`,
    );
    if (!ok) return;
    setBusy(a.package);
    setMessage(`Installing ${label}…`);
    api.installProvider(a.package).then(
      (r) => {
        setBusy(undefined);
        setMessage(r.note ?? `${label} is installed. Choose "Use this provider" above to switch to it.`);
        reload();
        onInstalled();
      },
      (e: unknown) => {
        setBusy(undefined);
        setMessage(`Not installed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  return (
    <section aria-label="Available providers">
      <h2>Available to install</h2>
      {message !== undefined && (
        <p class="message" role="status">
          {message}
        </p>
      )}
      {notInstalled.length === 0 ? (
        <p class="muted">
          Nothing else to install. To make a provider installable here, add its folder to the <code>available</code> list in{" "}
          <code>data/providers.json</code> (see the README); to suggest or contribute one, see CONTRIBUTING.md.
        </p>
      ) : (
        notInstalled.map((a) => (
          <article key={a.package} class="provider" aria-label={a.name ?? a.package}>
            <header>
              <h3>{a.name ?? a.package}</h3>
              <small>{a.package}</small>
            </header>
            {a.description !== undefined && <p>{a.description}</p>}
            <button type="button" class="primary" disabled={busy !== undefined} onClick={() => install(a)}>
              {busy === a.package ? "Installing…" : "Install"}
            </button>
          </article>
        ))
      )}
    </section>
  );
}

function ProviderSettingsForm({ provider, onSaved }: { provider: ProviderInfo; onSaved: () => void }) {
  const model = toFormModel(provider.manifest?.settings ?? [], provider.settings ?? {});
  const [values, setValues] = useState<Record<string, FormValue>>(() => Object.fromEntries(model.map((c) => [c.key, c.value])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string>();
  const set = (key: string, v: FormValue) => {
    setValues((old) => ({ ...old, [key]: v }));
  };

  const submit = (e: Event) => {
    e.preventDefault();
    const errs = formErrors(model, values);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    const update = formUpdate(model, values);
    api.saveProviderSettings(provider.manifest?.id ?? "", update).then(
      () => {
        setSaveError(undefined);
        setValues((old) => Object.fromEntries(Object.entries(old).map(([k, v]) => [k, model.find((c) => c.key === k)?.type === "secret" ? "" : v])));
        onSaved();
      },
      (err: unknown) => {
        setSaveError(err instanceof Error ? err.message : String(err));
      },
    );
  };

  return (
    <form class="settings" noValidate onSubmit={submit} aria-label={`${provider.manifest?.name ?? ""} settings`}>
      {model.map((c) => (
        <Field key={c.key} control={c} value={values[c.key] ?? c.value} error={errors[c.key]} onChange={(v) => set(c.key, v)} />
      ))}
      {saveError !== undefined && (
        <p class="bad" role="alert">
          {saveError}
        </p>
      )}
      <button type="submit">Save settings</button>
    </form>
  );
}

function Field({ control: c, value, error, onChange }: { control: FormControl; value: FormValue; error: string | undefined; onChange: (v: FormValue) => void }) {
  const id = `field-${c.key}`;
  const hint = c.envLocked
    ? "Set by an environment variable; change it in .env."
    : c.type === "secret"
      ? c.secretSet === true
        ? "Set. Type a new value to replace it."
        : "Not set."
      : undefined;
  const common = { id, disabled: c.envLocked, "aria-invalid": error !== undefined, "aria-describedby": `${id}-hint` };
  let input;
  switch (c.type) {
    case "boolean":
      input = <input type="checkbox" {...common} checked={value === true} onChange={(e) => onChange(e.currentTarget.checked)} />;
      break;
    case "select":
      input = (
        <select {...common} value={String(value)} onChange={(e) => onChange(e.currentTarget.value)}>
          {(c.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
      break;
    case "number":
      input = <input type="number" {...common} value={String(value)} min={c.min} max={c.max} step="any" onInput={(e) => onChange(e.currentTarget.value)} />;
      break;
    case "secret":
      input = (
        <input
          type="password"
          autoComplete="off"
          {...common}
          value={String(value)}
          placeholder={c.secretSet === true ? "••••••••" : ""}
          onInput={(e) => onChange(e.currentTarget.value)}
        />
      );
      break;
    case "string":
      input = <input type="text" autoComplete="off" {...common} value={String(value)} onInput={(e) => onChange(e.currentTarget.value)} />;
  }
  return (
    <div class="field">
      <label for={id}>
        {c.label}
        {c.required && " (required)"}
      </label>
      {input}
      <small id={`${id}-hint`}>
        {[c.description, hint].filter((x) => x !== undefined).join(" ")}
        {error !== undefined && <span class="bad"> {error}</span>}
      </small>
    </div>
  );
}

// ---------- settings ----------

const SETTINGS: { key: string; label: string; help: string }[] = [
  { key: "captureIntervalSec", label: "Capture interval (s)", help: "How often a clip is taken. Never shorter than the provider allows." },
  { key: "confirmedIntervalSec", label: "Interval once confirmed (s)", help: "Longest wait between clips while a confirmed song plays. Saves requests; set it to the capture interval to turn it off." },
  { key: "clipLengthSec", label: "Clip length (s)", help: "Empty uses the provider's default." },
  { key: "minConfirmations", label: "Matches needed to confirm", help: "A play counts as confirmed after this many consistent matches." },
  { key: "startToleranceSec", label: "Start time tolerance (s)", help: "Matches whose start times agree this closely are the same play." },
  { key: "playGapSec", label: "Gap that ends a play (s)", help: "A play ends after this long without a match." },
  { key: "streamLatencySec", label: "Stream latency (s)", help: "How far behind the broadcast you hear the stream (player: Video Stats → Latency To Broadcaster)." },
  { key: "vodOffsetSec", label: "VOD link offset (s)", help: "Added to every VOD link. Negative lands before the song starts." },
  { key: "streamRefreshSec", label: "Stream refresh (s)", help: "How often to re-check which Twitch stream is live." },
];

interface Switch {
  key: string;
  label: string;
  help: string;
  /** Until the app says otherwise; on unless given. */
  initially?: boolean;
}

const DISPLAY: Switch[] = [
  { key: "groupByStream", label: "Group by stream", help: "A heading for each broadcast. Without Twitch keys, for each channel and day." },
  { key: "showArtwork", label: "Album covers", help: "From the recognition provider, or else searched for on Apple's iTunes and Deezer, which sends them the song's artist and title." },
  { key: "showChannel", label: "Twitch channel", help: "The channel each song was heard on." },
  { key: "showVodNote", label: "“Music may be silent” note", help: "The reminder next to VOD links. It stays in the link's tooltip." },
  { key: "showCanScrobble", label: "“Can scrobble” text", help: "When off, only songs that won't scrobble say so, with the reason." },
];

/** Desktop app only: start with the computer. */
function StartupSection() {
  const { data, reload } = usePoll(api.startup, [], true);
  const [error, setError] = useState<string>();
  if (!data?.supported) return null;
  return (
    <section class="settings" aria-label="Startup">
      <h2>Startup</h2>
      <label class="switch">
        <input
          type="checkbox"
          checked={data.enabled}
          onChange={(e) => {
            const wanted = e.currentTarget.checked;
            api
              .setStartup(wanted)
              .then((now) => {
                setError(now.enabled === wanted ? undefined : "Windows didn't accept the change.");
              })
              .catch((err: unknown) => {
                setError(err instanceof Error ? err.message : String(err));
              })
              .finally(reload);
          }}
        />
        <span>
          Start with Windows
          <small>Starts in the tray when you sign in, without opening this window.</small>
        </span>
      </label>
      {error !== undefined && <p class="bad">Not saved: {error}</p>}
    </section>
  );
}

function BackupSection() {
  const [message, setMessage] = useState<{ text: string; bad: boolean }>();
  const [busy, setBusy] = useState(false);
  const run = (action: Promise<string>) => {
    setBusy(true);
    action
      .then(
        (text) => setMessage({ text, bad: false }),
        (e: unknown) => setMessage({ text: e instanceof Error ? e.message : String(e), bad: true }),
      )
      .finally(() => setBusy(false));
  };
  const download = async (kind: "backup" | "csv", extension: string) => {
    const url = URL.createObjectURL(await api.exportSongs(kind));
    const a = document.createElement("a");
    a.href = url;
    a.download = `livestream-scrobbler-${toLocalInput(Date.now()).slice(0, 10)}.${extension}`;
    a.click();
    // Give the browser time to start reading it.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return "File created.";
  };
  const restore = async (file: File) => {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error("This isn't a Livestream Scrobbler backup.");
    }
    const { added, skipped } = await api.restoreSongs(data);
    return `${String(added)} ${added === 1 ? "song" : "songs"} restored${skipped > 0 ? `, ${String(skipped)} already here` : ""}.`;
  };
  return (
    <section class="settings" aria-label="Backup">
      <h2>Backup and export</h2>
      <p class="muted">A backup holds all your songs and can be restored. It doesn't contain keys, sign-ins or settings. The CSV file is for spreadsheets.</p>
      <div class="actions">
        <button type="button" disabled={busy} onClick={() => run(download("backup", "json"))}>
          Download backup
        </button>
        <button type="button" disabled={busy} onClick={() => run(download("csv", "csv"))}>
          Export CSV
        </button>
      </div>
      <label>
        Restore a backup
        <input
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={(e) => {
            const input = e.currentTarget;
            const file = input.files?.[0];
            if (!file) return;
            run(restore(file));
            input.value = "";
          }}
        />
        <small>Adds the songs that are missing. Songs already here aren't changed.</small>
      </label>
      {message !== undefined && (
        <p class={message.bad ? "bad" : "message"} role={message.bad ? "alert" : "status"}>
          {message.text}
        </p>
      )}
    </section>
  );
}

const STREAM_DETAILS: Switch[] = [{ key: "showStreamDetails", label: "Show stream time and VOD link", help: "On each song. They are still recorded while this is off, so you can turn it back on." }];

const UPDATES: Switch[] = [{ key: "checkForUpdates", label: "Check for new versions", help: "Asks GitHub once a day and shows a notice here. Nothing is installed by itself." }];

const AUTO_SCROBBLE: Switch[] = [
  {
    key: "autoScrobble",
    label: "Scrobble approved songs automatically",
    help: "Sends each song about a minute after you approve it, once it has finished playing. You still approve every song yourself.",
    initially: false,
  },
];

/** Saved settings that apply as soon as they're clicked. */
function Switches({ items }: { items: readonly Switch[] }) {
  const { data, reload } = usePoll(api.settings, [], true);
  const [error, setError] = useState<string>();
  if (!data) return null;
  return (
    <>
      {items.map((d) => (
        <label class="switch" key={d.key}>
          <input
            type="checkbox"
            checked={(data[d.key] ?? d.initially ?? true) !== false}
            onChange={(e) => {
              api.saveSettings({ [d.key]: e.currentTarget.checked }).then(
                () => {
                  setError(undefined);
                  reload();
                },
                (err: unknown) => {
                  setError(err instanceof Error ? err.message : String(err));
                  reload();
                },
              );
            }}
          />
          <span>
            {d.label}
            <small>{d.help}</small>
          </span>
        </label>
      ))}
      {error !== undefined && <p class="bad">Not saved: {error}</p>}
    </>
  );
}

function DisplaySection() {
  return (
    <section class="settings" aria-label="Display">
      <h2>Display</h2>
      <Switches items={DISPLAY} />
    </section>
  );
}

function SettingsView() {
  const { data, error } = usePoll(api.settings, [], true);
  const [values, setValues] = useState<Record<string, string>>();
  const [caps, setCaps] = useState<string>("");
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (data && values === undefined) {
      setValues(Object.fromEntries(SETTINGS.map((s) => {
        const v = data[s.key];
        return [s.key, typeof v === "number" ? String(v) : ""];
      })));
      const c = data.providerDailyCaps;
      setCaps(typeof c === "object" ? Object.entries(c).map(([k, v]) => `${k}=${String(v)}`).join(", ") : "");
    }
  }, [data, values]);

  if (error !== undefined) return <p class="bad">Couldn't load settings: {error}</p>;
  if (!values) return <p>Loading…</p>;

  const submit = (e: Event) => {
    e.preventDefault();
    const update: AppSettings = {};
    for (const s of SETTINGS) {
      const v = values[s.key]?.trim() ?? "";
      if (v !== "") update[s.key] = Number(v);
    }
    const capEntries = caps
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x !== "")
      .map((x) => x.split("=").map((y) => y.trim()));
    if (capEntries.some((p) => p.length !== 2 || !Number.isInteger(Number(p[1])))) {
      setMessage("Daily caps must look like: audd=100, other=50");
      return;
    }
    update.providerDailyCaps = Object.fromEntries(capEntries.map(([k, v]) => [k ?? "", Number(v)]));
    api.saveSettings(update).then(
      () => setMessage("Settings saved."),
      (err: unknown) => setMessage(`Not saved: ${err instanceof Error ? err.message : String(err)}`),
    );
  };

  return (
    <section aria-label="Settings">
      <LastfmSection />
      <TwitchSection />
      <StartupSection />
      <DisplaySection />
      <BackupSection />
      <section class="settings" aria-label="Updates">
        <h2>Updates</h2>
        <Switches items={UPDATES} />
      </section>
      <h2>Capture and timing</h2>
      <form class="settings" onSubmit={submit} aria-label="App settings">
        {SETTINGS.map((s) => (
          <div class="field" key={s.key}>
            <label for={`setting-${s.key}`}>{s.label}</label>
            <input
              id={`setting-${s.key}`}
              type="number"
              step="any"
              value={values[s.key] ?? ""}
              onInput={(e) => {
                const v = e.currentTarget.value;
                setValues((old) => ({ ...old, [s.key]: v }));
              }}
            />
            <small>{s.help}</small>
          </div>
        ))}
        <div class="field">
          <label for="setting-caps">Daily request caps per provider</label>
          <input id="setting-caps" value={caps} placeholder="audd=100" onInput={(e) => setCaps(e.currentTarget.value)} />
          <small>Providers billed per request stop at 100 a day unless you set a cap here.</small>
        </div>
        {message !== undefined && (
          <p class="message" role="status">
            {message}
          </p>
        )}
        <button type="submit" class="primary">
          Save settings
        </button>
      </form>
    </section>
  );
}

// ---------- shell ----------

const DISMISSED_KEY = "dismissedUpdate";

/** The browser may refuse storage inside the extension's side panel. */
function dismissedUpdate(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function UpdateNotice() {
  const { data } = usePoll(api.update, []);
  const [dismissed, setDismissed] = useState(dismissedUpdate);
  if (!data || data.latest === null || data.latest === dismissed) return null;
  const { latest } = data;
  return (
    <p class="message" role="status">
      Version {latest} is available (you have {data.current}).{" "}
      <a href={data.url} target="_blank" rel="noreferrer noopener">
        Download
      </a>{" "}
      <button
        type="button"
        class="link"
        onClick={() => {
          setDismissed(latest);
          try {
            localStorage.setItem(DISMISSED_KEY, latest);
          } catch {
            // It comes back next time.
          }
        }}
      >
        skip this version
      </button>
    </p>
  );
}

const TABS = [
  { id: "plays", label: "Plays" },
  { id: "providers", label: "Providers" },
  { id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];

function App() {
  const [tab, setTab] = useState<Tab>(window.location.hash === "#settings" ? "settings" : "plays");
  return (
    <>
      <header class="top">
        <img class="logo" src="/ui/icon.svg" alt="" width={24} height={24} />
        <h1>Livestream Scrobbler</h1>
        <nav aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" class={tab === t.id ? "selected" : ""} aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <div class="scroll">
        <div class="page">
          <UpdateNotice />
          <StatusBar />
          <main>{tab === "plays" ? <PlaysView /> : tab === "providers" ? <ProvidersView /> : <SettingsView />}</main>
        </div>
      </div>
    </>
  );
}

const root = document.getElementById("app");
if (root) render(<App />, root);
