"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase } from "@/lib/supabase";
import { useToast } from "@/components/ToastProvider";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import Switch from "@/components/ui/Switch";
import SplitText from "@/components/ui/SplitText";
import {
  AlertTriangle,
  BookOpen,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2,
} from "lucide-react";

/** One course. The code is what a student row stores in `department`. */
interface Course {
  id: string;
  code: string;
  name: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

interface CourseForm {
  code: string;
  name: string;
  is_active: boolean;
}

const EMPTY_FORM: CourseForm = { code: "", name: "", is_active: true };

/** A missing table is a setup step, not a failure of the console. */
function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  return (
    error.code === "42P01" ||
    text.includes("does not exist") ||
    text.includes("schema cache") ||
    text.includes("Could not find the table")
  );
}

export default function CoursesPage() {
  const { pushToast } = useToast();

  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Course | null>(null);
  const [form, setForm] = useState<CourseForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [pendingDelete, setPendingDelete] = useState<Course | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (spinner = false) => {
    const supabase = getSupabase();
    if (!supabase) {
      setError("Supabase is not configured for this console.");
      setLoading(false);
      return;
    }
    if (spinner) setRefreshing(true);
    const { data, error: readError } = await supabase
      .from("courses")
      .select("id, code, name, is_active, created_at, updated_at")
      .order("code", { ascending: true });

    if (readError) {
      setError(
        isMissingTable(readError)
          ? "The courses table is missing. Run database/migrations/023_courses.sql in Supabase, then refresh."
          : readError.message,
      );
      setCourses([]);
    } else {
      setError(null);
      setCourses((data ?? []) as Course[]);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeCount = useMemo(() => courses.filter((c) => c.is_active).length, [courses]);

  const openNew = useCallback(() => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  }, []);

  const openEdit = useCallback((course: Course) => {
    setEditing(course);
    setForm({ code: course.code, name: course.name ?? "", is_active: course.is_active });
    setFormError(null);
    setFormOpen(true);
  }, []);

  const save = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;

    const code = form.code.trim().replace(/\s+/g, " ");
    const name = form.name.trim();
    if (!code) {
      setFormError("A course needs a code, for example CICI.");
      return;
    }

    setSaving(true);
    setFormError(null);

    if (!editing) {
      const { error: insertError } = await supabase
        .from("courses")
        .insert({ code, name: name || null, is_active: form.is_active });

      setSaving(false);
      if (insertError) {
        setFormError(
          insertError.code === "23505"
            ? `${code} is already on the list. Edit that row instead.`
            : insertError.message,
        );
        return;
      }
      pushToast("success", `${code} added. It shows in the course list at once.`);
      setFormOpen(false);
      void load();
      return;
    }

    const { error: updateError } = await supabase
      .from("courses")
      .update({ code, name: name || null, is_active: form.is_active })
      .eq("id", editing.id);

    if (updateError) {
      setSaving(false);
      setFormError(
        updateError.code === "23505"
          ? `${code} is already on the list.`
          : updateError.message,
      );
      return;
    }

    // A renamed code moves with the students on it, or they would keep a code
    // that no longer exists.
    let moved = 0;
    if (editing.code !== code) {
      const { data: touched } = await supabase
        .from("students")
        .update({ department: code })
        .eq("department", editing.code)
        .select("id");
      moved = touched?.length ?? 0;
    }

    setSaving(false);
    pushToast(
      "success",
      moved > 0
        ? `${editing.code} is now ${code}, and ${moved} ${moved === 1 ? "student moved" : "students moved"} with it.`
        : `${code} saved.`,
    );
    setFormOpen(false);
    void load();
  }, [editing, form, load, pushToast]);

  const toggle = useCallback(
    async (course: Course) => {
      const supabase = getSupabase();
      if (!supabase) return;
      const { error: toggleError } = await supabase
        .from("courses")
        .update({ is_active: !course.is_active })
        .eq("id", course.id);
      if (toggleError) {
        pushToast("error", toggleError.message);
        return;
      }
      pushToast(
        "success",
        course.is_active
          ? `${course.code} is off. It stays in the old records, but the forms stop offering it.`
          : `${course.code} is on again.`,
      );
      void load();
    },
    [load, pushToast],
  );

  const remove = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase || !pendingDelete) return;

    setDeleting(true);
    const { count, error: countError } = await supabase
      .from("students")
      .select("id", { count: "exact", head: true })
      .eq("department", pendingDelete.code);

    if (countError) {
      setDeleting(false);
      pushToast("error", countError.message);
      return;
    }
    if ((count ?? 0) > 0) {
      setDeleting(false);
      setPendingDelete(null);
      pushToast(
        "error",
        `${count} ${count === 1 ? "student still has" : "students still have"} ${pendingDelete.code}. Turn the course off instead, or move those students first.`,
      );
      return;
    }

    const { error: deleteError } = await supabase
      .from("courses")
      .delete()
      .eq("id", pendingDelete.id);

    setDeleting(false);
    setPendingDelete(null);
    if (deleteError) {
      pushToast("error", deleteError.message);
      return;
    }
    pushToast("success", "Course removed.");
    void load();
  }, [load, pendingDelete, pushToast]);

  return (
    <div>
      <div className="page-head flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <p className="page-kicker">Catalog</p>
          <SplitText as="h1" className="page-title" text="Courses" />
          <p className="page-sub">
            The course list behind enrollment, the people filter and the student record. Add a
            course here and it shows in the forms at once. The kiosk reads the code on each student.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {courses.length} {courses.length === 1 ? "course" : "courses"} · {activeCount} on
          </span>
          <Button
            variant="secondary"
            icon={<RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />}
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            Refresh
          </Button>
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={openNew}>
            New course
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-6 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] font-semibold text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <BookOpen className="h-3.5 w-3.5 text-primary-600" />
          <h2 className="panel-title">Course list</h2>
          <p className="panel-note">Code · name · state</p>
        </div>

        {loading ? (
          <div className="px-5 py-6 sm:px-6" role="status" aria-label="Loading the courses">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="mb-3 h-10 rounded-lg bg-surface-100" />
            ))}
          </div>
        ) : courses.length === 0 ? (
          <div className="px-5 py-10 text-center sm:px-6">
            <p className="text-[13px] font-semibold text-surface-700">No course yet.</p>
            <p className="mt-1 text-[12px] text-surface-500">
              Add the first one, then the enrollment form offers it.
            </p>
            <div className="mt-4 flex justify-center">
              <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={openNew}>
                New course
              </Button>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-[#eef2f9]">
            {courses.map((course) => (
              <li
                key={course.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 sm:px-6"
              >
                <span className="min-w-[5.5rem] font-mono text-[13px] font-bold text-surface-900">
                  {course.code}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-surface-500">
                  {course.name || "—"}
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.1em] ${
                    course.is_active
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-surface-100 text-surface-500"
                  }`}
                >
                  {course.is_active ? "On" : "Off"}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded-lg text-surface-500 hover:bg-surface-50 hover:text-surface-900"
                    onClick={() => openEdit(course)}
                    aria-label={`Edit ${course.code}`}
                    title={`Edit ${course.code}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded-lg text-surface-500 hover:bg-surface-50 hover:text-surface-900"
                    onClick={() => void toggle(course)}
                    aria-label={course.is_active ? `Turn ${course.code} off` : `Turn ${course.code} on`}
                    title={course.is_active ? "Turn off" : "Turn on"}
                  >
                    <Power className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="grid h-8 w-8 place-items-center rounded-lg text-surface-400 hover:bg-red-50 hover:text-red-600"
                    onClick={() => setPendingDelete(course)}
                    aria-label={`Remove ${course.code}`}
                    title={`Remove ${course.code}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog
        open={formOpen}
        onOpenChange={setFormOpen}
        kicker={editing ? "Edit course" : "New course"}
        title={editing ? editing.code : "Add a course"}
        description={
          editing
            ? "Rename the code and every student on it moves with it."
            : "The code is what a student record stores, so keep it short."
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save course" : "Add course"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label
              className="mb-1.5 block text-[13px] font-semibold text-surface-700"
              htmlFor="course-code"
            >
              Code
            </label>
            <input
              id="course-code"
              type="text"
              value={form.code}
              onChange={(event) => setForm((f) => ({ ...f, code: event.target.value }))}
              placeholder="e.g. CICI"
              className="input-field"
              autoComplete="off"
            />
          </div>
          <div>
            <label
              className="mb-1.5 block text-[13px] font-semibold text-surface-700"
              htmlFor="course-name"
            >
              Name <span className="font-normal text-surface-400">(optional)</span>
            </label>
            <input
              id="course-name"
              type="text"
              value={form.name}
              onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
              placeholder="e.g. BS in Computer Engineering"
              className="input-field"
              autoComplete="off"
            />
          </div>
          <Switch
            checked={form.is_active}
            onCheckedChange={(checked) => setForm((f) => ({ ...f, is_active: checked }))}
            label="Offer this course"
            hint="Off keeps the code on old records but hides it from new enrollment."
          />
          {formError && (
            <p className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-semibold text-red-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {formError}
            </p>
          )}
        </div>
      </Dialog>

      <Dialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        kicker="Remove course"
        title={pendingDelete ? `Remove ${pendingDelete.code}?` : "Remove course"}
        description="A course that still has students cannot be removed. Turn it off instead."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingDelete(null)} disabled={deleting}>
              Keep it
            </Button>
            <Button
              variant="danger"
              icon={<Trash2 className="h-4 w-4" />}
              onClick={() => void remove()}
              disabled={deleting}
            >
              {deleting ? "Removing…" : "Remove"}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-surface-600">
          {pendingDelete?.name || pendingDelete?.code} leaves the course list. A student record that
          still points at this code stops you here, so nothing is lost by mistake.
        </p>
      </Dialog>
    </div>
  );
}
