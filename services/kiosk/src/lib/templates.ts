"use client";

/**
 * Face template builder
 * =====================
 * A student can only be recognised when the tablet holds at least one face
 * template (an embedding) built from their enrolment photos. A photo that
 * contains no readable face — a group shot, a turned head, a dark scan —
 * leaves the student without a template, and until now the operator had no way
 * to fix that from the terminal.
 *
 * `rebuildFaceTemplates()` reads the stored photos again and writes the
 * templates. It is safe to run more than once: a student who already has a
 * usable template is skipped unless `force` is set.
 */

import { getAllStudents, storeStudents, type StoredStudent } from "./db";
import {
  detectFacesFromCanvas,
  getFaceEmbeddingFromCanvas,
  initFaceDetector,
  initFaceRecognizer,
} from "./face";
import { selectEnrollmentFace } from "./faceCrop";

export interface RebuildResult {
  /** Profiles that hold at least one photo. */
  total: number;
  /** Profiles that now have a usable face template. */
  built: number;
  /** Profiles that still have no template. */
  skipped: number;
}

/** `photo_url` holds a JSON array for some rows and a plain URL for others. */
export function photoUrlsOf(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const text = raw.trim();
  if (text.startsWith("[")) {
    try {
      const list: unknown = JSON.parse(text);
      if (Array.isArray(list)) return list.filter((v): v is string => typeof v === "string");
    } catch {
      return [];
    }
    return [];
  }
  return text.startsWith("http") ? [text] : [];
}

/** Load one photo into a canvas the detector can read. */
function loadPhotoCanvas(url: string): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    const timer = setTimeout(() => resolve(null), 15_000);

    image.onload = () => {
      clearTimeout(timer);
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(image, 0, 0);
      resolve(canvas);
    };
    image.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    image.src = url;
  });
}

/** Read every photo of one student and keep the templates that came out. */
async function templatesFor(student: StoredStudent): Promise<Float32Array[]> {
  const urls = photoUrlsOf(student.photo_url);
  const embeddings: Float32Array[] = [];

  for (const url of urls) {
    const canvas = await loadPhotoCanvas(url);
    if (!canvas) continue;

    const faces = detectFacesFromCanvas(canvas);
    // Never embed "whatever face was biggest": a group photo would file a
    // classmate's face under this student's name.
    const pick = selectEnrollmentFace(faces ?? [], canvas.width);
    if (!pick.ok) continue;

    const embedding = await getFaceEmbeddingFromCanvas(canvas, pick.face.bbox);
    if (embedding && embedding.length > 0) embeddings.push(embedding);
  }

  return embeddings;
}

/**
 * Build the face templates of ONE profile and store them.
 *
 * Returns how many templates were stored. The kiosk walks its roster with
 * this, one person at a time, so the screen keeps answering while a fresh
 * tablet fills in its templates.
 */
export async function buildTemplatesForStudent(student: StoredStudent): Promise<number> {
  const embeddings = await templatesFor(student);
  if (embeddings.length === 0) return 0;
  student.embeddings = embeddings;
  await storeStudents([student]);
  return embeddings.length;
}

/**
 * Rebuild the face templates of the stored profiles.
 *
 * @param force rebuild even when a profile already has a template
 * @param onProgress called after each profile, for the button label
 */
export async function rebuildFaceTemplates(
  force = false,
  onProgress?: (done: number, total: number) => void,
): Promise<RebuildResult> {
  if (!(await initFaceDetector().catch(() => false))) {
    throw new Error("The face detector did not load. Check the internet link.");
  }
  if (!(await initFaceRecognizer().catch(() => false))) {
    throw new Error("The face model did not load. Check the internet link.");
  }

  const students = (await getAllStudents()).filter((s) => photoUrlsOf(s.photo_url).length > 0);
  const targets = force ? students : students.filter((s) => s.embeddings.length === 0);

  let built = 0;
  let done = 0;

  for (const student of targets) {
    const embeddings = await templatesFor(student);
    if (embeddings.length > 0) {
      student.embeddings = embeddings;
      await storeStudents([student]);
      built += 1;
    }
    done += 1;
    onProgress?.(done, targets.length);
  }

  return {
    total: students.length,
    built,
    skipped: targets.length - built,
  };
}
