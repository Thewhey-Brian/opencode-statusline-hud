/** @jsxImportSource @opentui/solid */
// opencode-statusline-hud: a multi-row HUD under the OpenCode V2 prompt, the
// OpenCode sibling of claude-statusline-hud. Presets (cycle with /hud, or /hud <name>):
//   minimal   1 row : [Model · provider]  folder  ⎇ branch  +add -del
//   essential 2 rows: + context bar, prompt cache, live subagents / shells
//   full      3 rows: + session cost, elapsed time, cumulative tokens   (default)
//   vitals    4 rows: + CPU, memory, disk, battery, load
// Initial preset: OPENCODE_HUD_PRESET env > plugin option "preset" > saved choice > "full".
// Plugin option "slot": "replace" (default, takes over the built-in prompt footer),
// "after" or "before" (keeps the built-in footer and puts the HUD to its right / left).
// Context and cache logic follows opencode-plugin-statusline (MIT, Zorato).
import { Plugin } from "@opencode/plugin/tui";
import { createMemo, createSignal, For, onCleanup } from "solid-js";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";

const PRESETS = ["minimal", "essential", "full", "vitals"] as const;
type Preset = (typeof PRESETS)[number];
const ROWS: Record<Preset, number> = {
  minimal: 1,
  essential: 2,
  full: 3,
  vitals: 4,
};
const BAR = 12;
const CACHE_TTL_MS = 5 * 60_000;

type Tone = "muted" | "base" | "success" | "warning" | "error" | "info";
type Chunk = { text: string; tone: Tone };
type Row = Chunk[][]; // segments, each a list of chunks

const isPreset = (v: unknown): v is Preset =>
  typeof v === "string" && (PRESETS as readonly string[]).includes(v);

// ---------- formatting ----------
function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}
function bar(pct: number, width = BAR): string {
  const p = Math.max(0, Math.min(100, pct));
  const full = Math.floor((p * width) / 100);
  return "█".repeat(full) + "░".repeat(width - full);
}
function money(v: number): string {
  if (v > 0 && v < 0.005) return "<$0.01";
  return `$${v.toFixed(2)}`;
}
function elapsed(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}
function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)}G`;
}
function pctTone(p: number, warn = 50, bad = 80): Tone {
  return p >= bad ? "error" : p >= warn ? "warning" : "success";
}
function shortPath(dir: string | undefined): string {
  if (!dir) return "";
  const home = os.homedir();
  let d = dir.startsWith(home) ? "~" + dir.slice(home.length) : dir;
  const parts = d.split("/");
  if (parts.length > 4) d = [parts[0], "…", ...parts.slice(-2)].join("/");
  return d;
}

// ---------- session data ----------
type Any = any;
function latestUsage(messages: Any[], boundary?: string): Any | undefined {
  const bi = boundary ? messages.findIndex((m) => m.id === boundary) : -1;
  if (boundary && bi === -1) return undefined;
  const end = bi === -1 ? messages.length : bi;
  const ci = messages.findLastIndex(
    (m, i) => m.type === "compaction" && m.status === "completed" && i < end,
  );
  return messages.findLast(
    (m, i) =>
      m.type === "assistant" && m.tokens !== undefined && i > ci && i < end,
  );
}
const stepTokens = (t: Any) =>
  (t?.input ?? 0) +
  (t?.output ?? 0) +
  (t?.reasoning ?? 0) +
  (t?.cache?.read ?? 0) +
  (t?.cache?.write ?? 0);

// ---------- system vitals (sampled only in the vitals preset) ----------
type Vitals = {
  cpu?: number;
  memUsed?: number;
  memTotal?: number;
  diskFree?: number;
  diskTotal?: number;
  batt?: number;
  charging?: boolean;
  load?: number;
};
function cpuTimes() {
  let idle = 0,
    total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}
function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: 3000 }, (err, out) =>
        resolve(err ? "" : String(out)),
      );
    } catch {
      resolve("");
    }
  });
}
async function memUsedMac(): Promise<number | undefined> {
  const out = await run("vm_stat", []);
  if (!out) return undefined;
  const page = Number(/page size of (\d+)/.exec(out)?.[1] ?? 16384);
  const get = (k: string) =>
    Number(new RegExp(`${k}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
  // "App memory + wired + compressed", the figure Activity Monitor calls Memory Used.
  const used =
    (get("Anonymous pages") -
      get("Pages purgeable") +
      get("Pages wired down") +
      get("Pages occupied by compressor")) *
    page;
  return used > 0 ? used : undefined;
}
async function batteryMac(): Promise<{ batt?: number; charging?: boolean }> {
  const out = await run("pmset", ["-g", "batt"]);
  const m = /(\d+)%;\s*([a-zA-Z ]+);/.exec(out);
  if (!m) return {};
  return { batt: Number(m[1]), charging: !/discharging/i.test(m[2]) };
}
// Linux: "used" = total − MemAvailable (what free(1) and btop report).
function memUsedLinux(): number | undefined {
  try {
    const s = readFileSync("/proc/meminfo", "utf8");
    const kb = (k: string) =>
      Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(s)?.[1]);
    const total = kb("MemTotal");
    const avail = kb("MemAvailable");
    return Number.isFinite(total) && Number.isFinite(avail)
      ? (total - avail) * 1024
      : undefined;
  } catch {
    return undefined;
  }
}
function batteryLinux(): { batt?: number; charging?: boolean } {
  try {
    const base = "/sys/class/power_supply";
    const bat = readdirSync(base).find((d) => d.startsWith("BAT"));
    if (!bat) return {};
    const cap = Number(readFileSync(`${base}/${bat}/capacity`, "utf8").trim());
    const status = readFileSync(`${base}/${bat}/status`, "utf8").trim();
    return Number.isFinite(cap)
      ? { batt: cap, charging: !/discharging/i.test(status) }
      : {};
  } catch {
    return {};
  }
}

function Hud(props: {
  ctx: Plugin.Context;
  sessionID?: string;
  preset: () => Preset;
}) {
  const ctx = props.ctx;
  const theme: Any = ctx.theme;
  const data: Any = ctx.data;

  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 10_000);
  onCleanup(() => clearInterval(tick));

  // vitals
  const [vitals, setVitals] = createSignal<Vitals>({});
  let prev = cpuTimes();
  let slow = 0;
  const sample = async () => {
    if (props.preset() !== "vitals") return;
    const cur = cpuTimes();
    const dt = cur.total - prev.total;
    const cpu =
      dt > 0 ? Math.round(100 * (1 - (cur.idle - prev.idle) / dt)) : undefined;
    prev = cur;
    const v: Vitals = {
      ...vitals(),
      cpu,
      memTotal: os.totalmem(),
      load: os.loadavg()[0],
    };
    const mac = process.platform === "darwin";
    const linux = process.platform === "linux";
    v.memUsed =
      (mac ? await memUsedMac() : linux ? memUsedLinux() : undefined) ??
      os.totalmem() - os.freemem();
    try {
      const s = statfsSync("/");
      v.diskFree = s.bavail * s.bsize;
      v.diskTotal = s.blocks * s.bsize;
    } catch {}
    if (slow++ % 6 === 0) {
      if (mac) Object.assign(v, await batteryMac());
      else if (linux) Object.assign(v, batteryLinux());
    }
    setVitals(v);
  };
  const vt = setInterval(() => void sample(), 5_000);
  void sample();
  onCleanup(() => clearInterval(vt));

  // git diff counts (asked every 30 s at most)
  const [diff, setDiff] = createSignal<{ add: number; del: number }>({
    add: 0,
    del: 0,
  });
  let diffAt = 0;
  const refreshDiff = (location: Any) => {
    if (Date.now() - diffAt < 30_000) return;
    diffAt = Date.now();
    const vcs: Any = (ctx as Any).client?.vcs;
    if (typeof vcs?.status !== "function") return;
    try {
      vcs.status({ location }).then(
        (r: Any) => {
          let add = 0,
            del = 0;
          for (const f of r?.data ?? []) {
            if (Number.isFinite(f?.additions)) add += f.additions;
            if (Number.isFinite(f?.deletions)) del += f.deletions;
          }
          setDiff({ add, del });
        },
        () => {},
      );
    } catch {}
  };

  const session = createMemo<Any>(() =>
    props.sessionID ? data.session.get(props.sessionID) : undefined,
  );
  const messages = createMemo<Any[]>(() =>
    props.sessionID ? (data.session.message.list(props.sessionID) ?? []) : [],
  );
  const models = createMemo<Any[]>(
    () => data.location.model.list(session()?.location) ?? [],
  );
  const cost = createMemo<number>(() =>
    props.sessionID ? (data.session.cost(props.sessionID) ?? 0) : 0,
  );

  const tone = (t: Tone) => {
    if (t === "muted") return theme.text?.muted;
    if (t === "base") return theme.text?.base;
    return theme.text?.feedback?.[t]?.base ?? theme.text?.base;
  };

  const rows = createMemo<Row[]>(() => {
    const n = ROWS[props.preset()];
    const t = now();
    const out: Row[] = [];
    const msgs = messages();
    const sess = session();
    const last = latestUsage(msgs, sess?.revert?.messageID);

    // ----- row 1: model, folder, git -----
    let modelRef: Any = last?.model;
    if (!modelRef) {
      try {
        const c: Any = ctx;
        modelRef = c.model?.current?.() ?? c.ui?.model?.current?.();
      } catch {}
    }
    const mid = modelRef?.id ?? modelRef?.modelID;
    const pid = modelRef?.providerID;
    const info = models().find((m) => m.providerID === pid && m.id === mid);
    const name = info?.name ?? mid ?? "no model";
    const loc = sess?.location ?? ctx.location;
    const dir = loc?.directory ?? (ctx as Any).location?.directory;
    let branch: string | undefined;
    try {
      const v: Any = data.location.vcs.info(loc);
      branch = typeof v?.branch === "string" ? v.branch : v?.branch?.current;
    } catch {}
    if (dir) refreshDiff({ directory: dir });
    const d = diff();
    const r1: Row = [
      [
        { text: `[${name}`, tone: "info" },
        { text: pid ? ` · ${pid}]` : "]", tone: "muted" },
      ],
    ];
    if (dir) r1.push([{ text: shortPath(dir), tone: "base" }]);
    if (branch) {
      const seg: Chunk[] = [{ text: `⎇ ${branch}`, tone: "success" }];
      if (d.add) seg.push({ text: ` +${compact(d.add)}`, tone: "success" });
      if (d.del) seg.push({ text: ` -${compact(d.del)}`, tone: "error" });
      r1.push(seg);
    }
    out.push(r1);

    // ----- row 2: context, cache, live work -----
    if (n >= 2 && props.sessionID) {
      const r2: Row = [];
      const used = last ? stepTokens(last.tokens) : 0;
      const limit = info?.limit?.context;
      if (limit) {
        const p = Math.round((100 * used) / limit);
        r2.push([
          { text: "Ctx ", tone: "muted" },
          { text: bar(p), tone: pctTone(p, 40, 70) },
          { text: ` ${compact(used)}/${compact(limit)} `, tone: "base" },
          { text: `${p}%`, tone: pctTone(p, 40, 70) },
        ]);
      } else if (used)
        r2.push([
          { text: "Ctx ", tone: "muted" },
          { text: `${compact(used)} tok`, tone: "base" },
        ]);
      if (last) {
        const rd = last.tokens?.cache?.read ?? 0;
        const wr = last.tokens?.cache?.write ?? 0;
        const prompt = rd + wr + (last.tokens?.input ?? 0);
        if (prompt > 0 && (rd || wr)) {
          const left =
            (last.time?.completed ?? last.time?.created ?? t) +
            CACHE_TTL_MS -
            t;
          r2.push([
            { text: "Cache ", tone: "muted" },
            { text: `${Math.round((100 * rd) / prompt)}%`, tone: "base" },
            {
              text: left > 0 ? ` warm ${elapsed(left + 59_999)}` : " cold",
              tone: left > 60_000 ? "success" : left > 0 ? "warning" : "error",
            },
          ]);
        }
      }
      try {
        const subs = data.session
          .family(props.sessionID)
          .filter(
            (id: string) =>
              id !== props.sessionID && data.session.status(id) === "running",
          ).length;
        const shells = (data.shell.list(ctx.location) ?? []).filter(
          (s: Any) => s.metadata?.sessionID === props.sessionID,
        ).length;
        const busy = data.session.status(props.sessionID) === "running";
        const parts = [
          busy ? "● working" : undefined,
          subs ? `${subs} subagent${subs > 1 ? "s" : ""}` : undefined,
          shells ? `${shells} shell${shells > 1 ? "s" : ""}` : undefined,
        ].filter(Boolean);
        if (parts.length)
          r2.push([
            { text: parts.join(" · "), tone: busy ? "warning" : "base" },
          ]);
      } catch {}
      if (r2.length) out.push(r2);
    }

    // ----- row 3: cost, time, tokens -----
    if (n >= 3 && props.sessionID) {
      const r3: Row = [];
      const c = cost();
      r3.push([
        { text: "Cost ", tone: "muted" },
        {
          text: money(c),
          tone: c >= 5 ? "error" : c >= 1 ? "warning" : "base",
        },
      ]);
      const created = sess?.time?.created;
      if (created)
        r3.push([
          { text: "Time ", tone: "muted" },
          { text: elapsed(t - created), tone: "base" },
        ]);
      let tin = 0,
        tout = 0,
        think = 0,
        cread = 0,
        turns = 0;
      for (const m of msgs) {
        if (m.type !== "assistant" || !m.tokens) continue;
        turns++;
        tin +=
          (m.tokens.input ?? 0) +
          (m.tokens.cache?.read ?? 0) +
          (m.tokens.cache?.write ?? 0);
        tout += m.tokens.output ?? 0;
        think += m.tokens.reasoning ?? 0;
        cread += m.tokens.cache?.read ?? 0;
      }
      if (turns) {
        const seg: Chunk[] = [
          { text: "Tok ", tone: "muted" },
          { text: `in ${compact(tin)}`, tone: "base" },
          { text: ` out ${compact(tout)}`, tone: "base" },
        ];
        if (think)
          seg.push({ text: ` think ${compact(think)}`, tone: "muted" });
        r3.push(seg);
        r3.push([
          { text: "Steps ", tone: "muted" },
          { text: String(turns), tone: "base" },
        ]);
      }
      out.push(r3);
    }

    // ----- row 4: vitals -----
    if (n >= 4) {
      const v = vitals();
      const r4: Row = [];
      if (v.cpu !== undefined)
        r4.push([
          { text: "CPU ", tone: "muted" },
          { text: bar(v.cpu, 6), tone: pctTone(v.cpu, 60, 85) },
          { text: ` ${v.cpu}%`, tone: pctTone(v.cpu, 60, 85) },
        ]);
      if (v.memUsed && v.memTotal) {
        const p = Math.round((100 * v.memUsed) / v.memTotal);
        r4.push([
          { text: "Mem ", tone: "muted" },
          { text: bar(p, 6), tone: pctTone(p, 70, 90) },
          {
            text: ` ${gb(v.memUsed)}/${gb(v.memTotal)}`,
            tone: pctTone(p, 70, 90),
          },
        ]);
      }
      if (v.diskFree && v.diskTotal) {
        const p = Math.round(100 * (1 - v.diskFree / v.diskTotal));
        r4.push([
          { text: "Disk ", tone: "muted" },
          { text: `${gb(v.diskFree)} free`, tone: pctTone(p, 80, 92) },
        ]);
      }
      if (v.batt !== undefined)
        r4.push([
          { text: v.charging ? "⚡" : "Bat ", tone: "muted" },
          {
            text: `${v.batt}%`,
            tone: v.charging
              ? "success"
              : v.batt < 20
                ? "error"
                : v.batt < 40
                  ? "warning"
                  : "base",
          },
        ]);
      if (v.load !== undefined)
        r4.push([
          { text: "Load ", tone: "muted" },
          {
            text: v.load.toFixed(1),
            tone: v.load > os.cpus().length ? "warning" : "base",
          },
        ]);
      if (r4.length) out.push(r4);
    }
    return out;
  });

  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={1}>
      <For each={rows()}>
        {(row) => (
          <text wrapMode="none" truncate flexShrink={1} minWidth={0}>
            <For each={row}>
              {(seg, i) => (
                <>
                  <span style={{ fg: tone("muted") }}>
                    {i() === 0 ? "" : "  │  "}
                  </span>
                  <For each={seg}>
                    {(c) => <span style={{ fg: tone(c.tone) }}>{c.text}</span>}
                  </For>
                </>
              )}
            </For>
          </text>
        )}
      </For>
    </box>
  );
}

export default Plugin.define({
  id: "statusline-hud",
  setup(context) {
    const [saved, update] = context.storage.store("hud", {
      initial: { preset: "full" as string },
    });
    const env = process.env.OPENCODE_HUD_PRESET;
    const opt = (context.options as Any)?.preset;
    const [preset, setPreset] = createSignal<Preset>(
      isPreset(env)
        ? env
        : isPreset(opt)
          ? opt
          : isPreset(saved.preset)
            ? saved.preset
            : "full",
    );
    const choose = (p: Preset) => {
      setPreset(p);
      void update((d) => {
        d.preset = p;
      });
      context.ui.toast?.show?.({
        title: "HUD",
        message: `preset: ${p} (${ROWS[p]} row${ROWS[p] > 1 ? "s" : ""})`,
        variant: "info",
        duration: 1500,
      });
    };

    context.keymap.layer(() => ({
      commands: [
        {
          id: "hud.preset",
          title: "HUD: switch preset",
          description:
            "Cycle minimal → essential → full → vitals, or /hud <name>",
          group: "HUD",
          palette: true,
          slash: { name: "hud", arguments: true },
          run: (input?: string) => {
            const arg = (input ?? "").trim().toLowerCase();
            if (isPreset(arg)) return choose(arg);
            choose(PRESETS[(PRESETS.indexOf(preset()) + 1) % PRESETS.length]);
          },
        },
      ],
    }));

    // By default take over the built-in prompt footer (usage text, hints,
    // folder:branch); the HUD shows the same facts and more. Option slot:
    // "after" / "before" keeps the built-in footer and adds the HUD beside it.
    const where = (context.options as Any)?.slot;
    const render = (input: { sessionID?: string }) => (
      <Hud ctx={context} sessionID={input.sessionID} preset={preset} />
    );
    if (where === "after")
      return context.ui.slot({ after: "prompt.footer", render });
    if (where === "before")
      return context.ui.slot({ before: "prompt.footer", render });
    return context.ui.slot({ replace: "prompt.footer", render });
  },
});
