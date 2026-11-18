"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { AlertTriangle, ArrowRight, Eye, EyeOff } from "lucide-react";

// Demo operator account shown under the form. Hardcoded on purpose so deployed
// builds show it with no environment setup (capstone demo account).
const DEMO_EMAIL = "demo@isufst.edu.ph";
const DEMO_PASSWORD = "SmartGate2026!";

/**
 * What the console actually does — kept as plain capabilities, not invented
 * statistics. A login screen that quotes "99.9% uptime" it cannot know is the
 * first thing a panel reviewer asks about.
 */
const CAPABILITIES = [
  { label: "Face recognition", detail: "template per student" },
  { label: "Uniform check", detail: "on the tablet" },
  { label: "Gate log", detail: "every entry, timed" },
];

/** Dot field: the requested motif, used as depth rather than decoration. */
function DotField() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 opacity-[0.22]"
      style={{
        backgroundImage: "radial-gradient(rgba(255,255,255,0.85) 1px, transparent 1px)",
        backgroundSize: "22px 22px",
        maskImage: "radial-gradient(130% 100% at 18% 0%, #000 8%, transparent 68%)",
        WebkitMaskImage: "radial-gradient(130% 100% at 18% 0%, #000 8%, transparent 68%)",
      }}
    />
  );
}

/**
 * The gate, drawn: a corridor grid running to a single vanishing point, the
 * arch a student stands in, and one scanning band moving through it. Everything
 * is hairline stroke work on the same grid as the panel; the scan is the only
 * thing that animates.
 */
function GateArtwork() {
  const vanishingX = 260;
  const floorRungs: Array<[number, number]> = [
    [268, 152],
    [296, 186],
    [330, 222],
    [370, 262],
    [416, 306],
  ];

  return (
    <svg
      viewBox="0 0 520 430"
      fill="none"
      aria-hidden="true"
      className="h-full w-full"
      preserveAspectRatio="xMidYMax meet"
    >
      <defs>
        <linearGradient
          id="gate-arch"
          x1="260"
          y1="150"
          x2="260"
          y2="430"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#c7d2fe" stopOpacity="0.95" />
          <stop offset="1" stopColor="#6366f1" stopOpacity="0.05" />
        </linearGradient>
        <linearGradient id="gate-scan-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a5b4fc" stopOpacity="0.38" />
          <stop offset="1" stopColor="#a5b4fc" stopOpacity="0" />
        </linearGradient>
        <clipPath id="gate-door">
          <path d="M164 430V212a96 96 0 0 1 192 0v218Z" />
        </clipPath>
      </defs>

      {/* corridor */}
      <g stroke="#ffffff" strokeOpacity="0.075" strokeWidth="1">
        {[-4, -3, -2, -1, 1, 2, 3, 4].map((i) => (
          <line key={i} x1={vanishingX + i * 44} y1="430" x2={vanishingX + i * 10} y2="258" />
        ))}
        {floorRungs.map(([y, w]) => (
          <line key={y} x1={vanishingX - w / 2} y1={y} x2={vanishingX + w / 2} y2={y} />
        ))}
      </g>

      {/* the aperture: solid outer arch, dashed inner reading line */}
      <path d="M164 430V212a96 96 0 0 1 192 0v218" stroke="url(#gate-arch)" strokeWidth="2" />
      <path
        d="M192 430V216a68 68 0 0 1 136 0v214"
        stroke="#ffffff"
        strokeOpacity="0.2"
        strokeWidth="1"
        strokeDasharray="2 7"
      />

      {/* scan: a soft band with a bright read line at its leading edge */}
      <g clipPath="url(#gate-door)">
        <rect
          className="gate-scan"
          x="164"
          y="190"
          width="192"
          height="150"
          fill="url(#gate-scan-grad)"
        />
        <rect className="gate-scan-line" x="164" y="190" width="192" height="1.5" fill="#c7d2fe" />
      </g>

      {/* floor ruler */}
      <g stroke="#ffffff" strokeOpacity="0.2">
        {Array.from({ length: 22 }, (_, i) => (
          <line key={i} x1={44 + i * 20} y1="428" x2={44 + i * 20} y2={i % 5 === 0 ? 417 : 423} />
        ))}
      </g>
    </svg>
  );
}

/** Live clock. Renders a placeholder until mounted so SSR and hydration agree. */
function Clock() {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!now) return <span aria-hidden="true">--:--:--</span>;

  return (
    <span suppressHydrationWarning>
      {now.toLocaleTimeString("en-PH", { hour12: false })} ·{" "}
      {now.toLocaleDateString("en-PH", { day: "2-digit", month: "short" })}
    </span>
  );
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [schoolName, setSchoolName] = useState(
    "Iloilo State University of Fisheries Science and Technology",
  );
  const router = useRouter();

  // Branding from system_settings (public read — same source the kiosk syncs)
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) return;
    (async () => {
      try {
        const { data } = await supabase.from("system_settings").select("key, value");
        if (!data) return;
        const map: Record<string, string> = {};
        for (const row of data) map[row.key] = row.value;
        if (map.school_name && map.school_name !== "Smart Academy") setSchoolName(map.school_name);
      } catch {
        /* keep fallback */
      }
    })();
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    const supabase = getSupabase();
    if (!supabase) {
      setError("Supabase not configured. Check .env.local");
      setLoading(false);
      return;
    }

    const { error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (authError) {
      setError(authError.message);
      setLoading(false);
      return;
    }

    router.push("/dashboard");
  };

  return (
    <main className="min-h-screen bg-white lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(430px,510px)]">
      {/* ─── The gate ─────────────────────────────────────────── */}
      <section className="relative isolate flex flex-col overflow-hidden bg-surface-950 text-white">
        <DotField />

        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-24 right-0 top-0 hidden w-[58%] opacity-90 sm:block"
        >
          <GateArtwork />
        </div>

        <div className="relative flex min-h-[15rem] flex-1 flex-col px-6 pb-8 pt-7 sm:px-10 sm:pb-10 lg:min-h-screen lg:pt-10">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white p-1 ring-1 ring-white/15">
              <img src="/isufst-logo.png" alt="" className="h-full w-full object-contain" />
            </span>
            <div className="leading-tight">
              <p className="text-[13px] font-semibold tracking-tight text-white/90">
                ISUFST · CICT
              </p>
              <p className="font-mono text-[9.5px] uppercase tracking-[0.22em] text-white/40">
                Access control system
              </p>
            </div>
          </div>

          <div className="mt-7 max-w-[26rem] sm:mt-14 lg:my-auto">
            <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-indigo-300/85">
              Admin console
            </p>
            <h1 className="mt-3 text-[clamp(2.6rem,5vw,4rem)] font-extrabold leading-[0.88] tracking-[-0.045em]">
              One gate.
              <br />
              <span className="text-white/40">Every entry.</span>
            </h1>
            <p className="mt-5 max-w-sm text-[13px] leading-relaxed text-white/50">{schoolName}</p>

            {/* Desktop-only: on a phone the capability strip would push the
                sign-in fields below the fold. */}
            <dl className="mt-8 hidden grid-cols-3 gap-px overflow-hidden rounded-xl bg-white/10 ring-1 ring-white/10 sm:grid">
              {CAPABILITIES.map((item) => (
                <div key={item.label} className="bg-surface-950/85 px-3 py-3.5">
                  <dt className="text-[11px] font-semibold leading-tight text-white/80">
                    {item.label}
                  </dt>
                  <dd className="mt-1 font-mono text-[9px] uppercase leading-tight tracking-[0.1em] text-white/35">
                    {item.detail}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="mt-8 flex items-center justify-between gap-4 border-t border-white/10 pt-4 font-mono text-[9.5px] uppercase tracking-[0.16em] text-white/35 lg:mt-0">
            <Clock />
            <span className="text-right">Authorized personnel only</span>
          </div>
        </div>
      </section>

      {/* ─── The form ─────────────────────────────────────────── */}
      <section className="flex min-h-[34rem] items-center justify-center border-surface-200 bg-white px-5 py-12 sm:px-10 lg:min-h-screen lg:border-l">
        <div className="sheet-rise w-full max-w-[24rem]">
          <p className="font-mono text-[10px] uppercase tracking-[0.26em] text-primary-600">
            Admin sign in
          </p>
          <h2 className="mt-2 text-[1.65rem] font-bold leading-tight tracking-[-0.02em] text-surface-900">
            Welcome back
          </h2>
          <p className="mt-1.5 text-[13px] text-surface-500">
            Use your university operator account to continue.
          </p>

          {isSupabaseConfigured() ? (
            <form onSubmit={handleLogin} className="mt-8 space-y-4">
              <div>
                <label
                  htmlFor="email"
                  className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-surface-500"
                >
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@school.edu"
                  autoComplete="username"
                  className="h-12 w-full rounded-xl border border-surface-200 bg-surface-50/70 px-3.5 text-sm font-medium text-surface-900 outline-none transition-colors placeholder:text-surface-400 focus:border-primary-500 focus:bg-white focus:ring-4 focus:ring-primary-500/10"
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="mb-1.5 block font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-surface-500"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={reveal ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    className="h-12 w-full rounded-xl border border-surface-200 bg-surface-50/70 pl-3.5 pr-12 text-sm font-medium text-surface-900 outline-none transition-colors placeholder:text-surface-400 focus:border-primary-500 focus:bg-white focus:ring-4 focus:ring-primary-500/10"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setReveal((v) => !v)}
                    aria-label={reveal ? "Hide password" : "Show password"}
                    aria-pressed={reveal}
                    className="absolute right-1.5 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-surface-400 transition-colors hover:bg-surface-100 hover:text-surface-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/40"
                  >
                    {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border-l-2 border-red-500 bg-red-50 px-3 py-2 text-[12.5px] font-medium leading-snug text-red-800"
                >
                  <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                aria-busy={loading}
                className="group flex h-12 w-full items-center justify-between gap-2 rounded-xl bg-surface-950 pl-5 pr-4 text-sm font-semibold text-white transition-colors hover:bg-surface-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-surface-900/20 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>{loading ? "Signing in…" : "Sign in"}</span>
                <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </button>
            </form>
          ) : (
            <div className="mt-8 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
              <p className="flex items-center gap-2 text-[13px] font-bold text-amber-800">
                <AlertTriangle className="h-4 w-4" />
                Supabase not configured
              </p>
              <p className="mt-2 text-[12.5px] leading-relaxed text-amber-800/80">
                Create a <code className="font-mono text-[11.5px]">.env.local</code> in this service
                with:
              </p>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-white/70 p-3 font-mono text-[10.5px] leading-relaxed text-amber-900 ring-1 ring-amber-200/70">
                NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co{"\n"}
                NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
              </pre>
            </div>
          )}

          {DEMO_EMAIL && DEMO_PASSWORD && (
            <div className="mt-6 rounded-xl border border-dashed border-surface-300 bg-surface-50/60 p-4">
              <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-surface-500">
                Demo operator
              </p>
              <div className="mt-2 space-y-0.5 font-mono text-[11.5px] leading-relaxed text-surface-700">
                <p className="truncate">{DEMO_EMAIL}</p>
                <p>{DEMO_PASSWORD}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEmail(DEMO_EMAIL);
                  setPassword(DEMO_PASSWORD);
                  setError("");
                }}
                className="mt-3 w-full rounded-lg border border-surface-200 bg-white py-2 text-[12px] font-semibold text-surface-700 transition-colors hover:border-surface-300 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/30"
              >
                Fill demo credentials
              </button>
            </div>
          )}

          <p className="mt-8 text-center font-mono text-[9.5px] uppercase tracking-[0.16em] text-surface-400">
            ISUFST · CICT · Smart Gate
          </p>
        </div>
      </section>
    </main>
  );
}
