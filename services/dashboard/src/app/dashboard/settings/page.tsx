"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { getSupabase } from "@/lib/supabase";
import { useToast } from "@/components/ToastProvider";
import { FormSkeleton } from "@/components/Skeleton";
import Button from "@/components/ui/Button";
import Switch from "@/components/ui/Switch";
import SplitText from "@/components/ui/SplitText";
import { Save, ShieldCheck, SlidersHorizontal, Clock3 } from "lucide-react";

// ─── Types ──────────────────────────────────────────────────

interface Setting {
  key: string;
  value: string;
  description: string | null;
}

// Keys the system actually uses (kiosk reads these from system_settings)
const SETTING_META: Record<
  string,
  {
    label: string;
    type: "text" | "number" | "boolean";
    description: string;
    min?: number;
    max?: number;
    step?: number;
  }
> = {
  school_name: {
    label: "School name",
    type: "text",
    description: "Shown in the navigation of every app — dashboard, guard station and kiosk.",
  },
  school_initials: {
    label: "School initials",
    type: "text",
    description:
      "The short badge on the logo, and the name the kiosk speaks in its welcome message.",
  },
  face_recognition_threshold: {
    label: "Face match threshold",
    type: "number",
    description:
      "The minimum cosine similarity before the kiosk accepts a face. Higher is stricter: fewer false accepts, more false rejects. The kiosk holds a 0.50 floor and refuses to go below it.",
    min: 0.5,
    max: 0.9,
    step: 0.01,
  },
  sync_interval_minutes: {
    label: "Sync interval",
    type: "number",
    description: "How often each kiosk refreshes students and settings from the cloud.",
    min: 5,
    max: 1440,
    step: 5,
  },
  voice_enabled: {
    label: "Voice announcements",
    type: "boolean",
    description:
      "The kiosk plays a welcome chime and speaks the school name on a grant, a denial and an override.",
  },
};

const KNOWN_KEYS = Object.keys(SETTING_META);

/**
 * Keys the tablet no longer reads. The rows can still sit in the table from an
 * older version, so they are hidden instead of shown as managed settings.
 */
const RETIRED_KEYS = new Set([
  "uniform_detection_enabled",
  "gate_open_duration",
  "allow_qr_entry",
  "lockdown_mode",
  "lockdown_reason",
]);

/**
 * Keys the console does not show. The kiosk still reads the face threshold
 * from the cloud, so the row stays in the table; the console hides it.
 */
const HIDDEN_KEYS = new Set(["face_recognition_threshold"]);

/** Keys from the retired uniform, YOLO and fingerprint models. */
const RETIRED_KEY_RE = /^(uniform_|yolo_|fingerprint_)|_uniform|^gate_open_duration$/;

const SETTING_DEFAULTS: Record<string, string> = {};

/** Which panel each setting sits in. */
const SECTIONS: { title: string; icon: typeof SlidersHorizontal; keys: string[] }[] = [
  {
    title: "Recognition",
    icon: SlidersHorizontal,
    keys: ["voice_enabled"],
  },
  {
    title: "Identity",
    icon: ShieldCheck,
    keys: ["school_name", "school_initials"],
  },
  {
    title: "Sync",
    icon: Clock3,
    keys: ["sync_interval_minutes"],
  },
];

function unitFor(key: string) {
  if (key === "sync_interval_minutes") return "minutes";
  if (key === "face_recognition_threshold") return "0.50 – 0.90";
  return "";
}

export default function SettingsPage() {
  const router = useRouter();
  const { pushToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Setting[]>([]);
  /** The values as last loaded or saved, so a revert clears "Unsaved changes". */
  const [savedValues, setSavedValues] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;

    const settingsRes = await supabase.from("system_settings").select("key, value, description");

    if (settingsRes.error) {
      pushToast("error", `Settings: ${settingsRes.error.message}`);
    } else {
      const rows = settingsRes.data ?? [];
      const byKey = new Map(rows.map((r) => [r.key, r]));
      // Every known key gets a row, even before it is saved for the first time.
      const known = KNOWN_KEYS.filter((key) => !HIDDEN_KEYS.has(key)).map(
        (key) =>
          byKey.get(key) ?? {
            key,
            value: SETTING_DEFAULTS[key] ?? "",
            description: null,
          },
      );
      const extras = rows.filter(
        (r) =>
          !KNOWN_KEYS.includes(r.key) &&
          !RETIRED_KEYS.has(r.key) &&
          !HIDDEN_KEYS.has(r.key) &&
          !RETIRED_KEY_RE.test(r.key),
      );
      setSettings([...known, ...extras]);
      setSavedValues(Object.fromEntries([...known, ...extras].map((s) => [s.key, s.value])));
    }
    setLoading(false);
  }, [pushToast]);

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      router.push("/login");
      return;
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) {
        router.push("/login");
        return;
      }
      void loadAll();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const knownSettings = useMemo(
    () => settings.filter((s) => KNOWN_KEYS.includes(s.key)),
    [settings],
  );
  const orphanKeys = useMemo(() => settings.filter((s) => !KNOWN_KEYS.includes(s.key)), [settings]);

  function updateSetting(key: string, value: string) {
    setSettings((prev) => prev.map((s) => (s.key === key ? { ...s, value } : s)));
  }

  // Dirty means a value differs from the one on record, not just that a field
  // was touched: putting a value back leaves nothing to save.
  const dirty = useMemo(
    () => settings.some((s) => (savedValues[s.key] ?? "") !== s.value),
    [settings, savedValues],
  );

  function byKey(key: string) {
    return knownSettings.find((s) => s.key === key) ?? null;
  }

  async function saveSettings() {
    setSaving(true);
    const supabase = getSupabase();
    if (!supabase) {
      setSaving(false);
      return;
    }

    const updates = knownSettings.map((s) => ({ key: s.key, value: s.value }));
    const { error } = await supabase.from("system_settings").upsert(updates, {
      onConflict: "key",
    });
    if (error) {
      pushToast("error", error.message);
    } else {
      setSavedValues(Object.fromEntries(knownSettings.map((s) => [s.key, s.value])));
      pushToast("success", "Settings saved — every kiosk picks this up on its next sync");
    }
    setSaving(false);
  }

  return (
    <div>
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">System</p>
          <SplitText as="h1" className="page-title" text="Settings" />
          <p className="page-sub">Recognition tuning, identity and sync.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {dirty ? "Unsaved changes" : "Everything saved"}
          </span>
          <Button
            variant="primary"
            data-assist="settings-save"
            icon={<Save className="h-4 w-4" />}
            onClick={() => void saveSettings()}
            disabled={saving || !dirty}
          >
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>

      {loading ? (
        <FormSkeleton sections={3} />
      ) : (
        <div className="space-y-6">
          {SECTIONS.map((section) => {
            const rows = section.keys.map(byKey).filter(Boolean) as Setting[];
            if (rows.length === 0) return null;
            return (
              <section key={section.title} className="panel">
                <div className="panel-head">
                  <section.icon className="h-3.5 w-3.5 text-primary-600" />
                  <h2 className="panel-title">{section.title}</h2>
                  <p className="panel-note">Read by the kiosk on sync</p>
                </div>
                <div className="px-5 sm:px-6">
                  {rows.map((setting) => {
                    const meta = SETTING_META[setting.key];
                    if (!meta) return null;
                    const unit = unitFor(setting.key);

                    if (meta.type === "boolean") {
                      return (
                        <div key={setting.key} className="form-row">
                          <div>
                            <p className="form-row-label">{meta.label}</p>
                            <p className="form-row-hint">{meta.description}</p>
                          </div>
                          <div className="flex items-center">
                            <Switch
                              checked={setting.value === "true"}
                              onCheckedChange={(next) =>
                                updateSetting(setting.key, next ? "true" : "false")
                              }
                              label={setting.value === "true" ? "On" : "Off"}
                            />
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={setting.key} className="form-row">
                        <div>
                          <label className="form-row-label" htmlFor={setting.key}>
                            {meta.label}
                          </label>
                          <p className="form-row-hint">{meta.description}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <input
                            id={setting.key}
                            type={meta.type === "number" ? "number" : "text"}
                            value={setting.value}
                            min={meta.min}
                            max={meta.max}
                            step={meta.step}
                            onChange={(event) => updateSetting(setting.key, event.target.value)}
                            className="form-input max-w-[240px]"
                          />
                          {unit && (
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">
                              {unit}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {orphanKeys.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <ShieldCheck className="h-3.5 w-3.5 text-slate-500" />
                <h2 className="panel-title">Managed by the system</h2>
              </div>
              <div className="p-5 sm:p-6">
                <p className="mb-4 max-w-prose text-[13px] font-medium leading-relaxed text-slate-500">
                  These keys are written by the apps themselves. They are listed so the table is not
                  a mystery, but they are not edited here.
                </p>
                <div className="flex flex-wrap gap-2">
                  {orphanKeys.map((orphan) => (
                    <span
                      key={orphan.key}
                      className="rounded-md border border-[#e3eaf5] bg-[#f8fafd] px-2 py-1 font-mono text-[10.5px] font-semibold text-slate-600"
                    >
                      {orphan.key}
                    </span>
                  ))}
                </div>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <Clock3 className="h-3.5 w-3.5 text-slate-500" />
              <h2 className="panel-title">How a change reaches the gate</h2>
            </div>
            <div className="px-5 sm:px-6">
              <div className="form-row">
                <div>
                  <p className="form-row-label">Delivery</p>
                  <p className="form-row-hint">
                    A save writes to the cloud. The kiosk reads the new values on its next sync, or
                    at once when the operator presses Force sync on the tablet.
                  </p>
                </div>
                <div className="flex items-center">
                  <span className="state-badge">
                    <i />
                    Cloud first, tablet second
                  </span>
                </div>
              </div>
              <div className="form-row">
                <div>
                  <p className="form-row-label">Works without internet</p>
                  <p className="form-row-hint">
                    The kiosk keeps its last settings and records on the tablet. A save made while a
                    kiosk is offline arrives when that kiosk reconnects.
                  </p>
                </div>
                <div className="flex items-center">
                  <span className="state-badge" data-tone="warn">
                    <i />
                    Waits in the queue
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
