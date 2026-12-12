"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowUpRight, Compass, Send, X } from "lucide-react";

/**
 * The gate guide. It is not a language model: it matches the words you type
 * against a fixed list of answers about this console, then moves you to the
 * screen and lights up the button you asked about. Every answer here is a
 * promise the console can keep, so the guide can never invent a feature.
 */

interface Step {
  /** Route the answer lives on. */
  href: string;
  /** data-assist key of the control to light up, when there is one. */
  anchor?: string;
  /** Page name, for the "Take me there" label. */
  place: string;
}

interface Guide {
  id: string;
  /** Lower-case words or phrases the question must contain. */
  keywords: string[];
  title: string;
  body: string;
  step?: Step;
}

const GUIDES: Guide[] = [
  {
    id: "enroll",
    keywords: [
      "enrol",
      "enroll",
      "enrollment",
      "enrolment",
      "new student",
      "add student",
      "register student",
      "add a student",
    ],
    title: "To enrol a student",
    body: "Open People and press New Enrollment. Step 1 takes the school ID and the face photos, step 2 the profile, step 3 saves it. The kiosk gets the new profile on its next sync.",
    step: { href: "/dashboard/students", anchor: "new-enrollment", place: "People" },
  },
  {
    id: "guest",
    keywords: ["guest", "visitor", "visit", "pass", "walk in"],
    title: "To register a guest",
    body: "Open People and press New Guest. Take the photos, then enter the name, the purpose, the host and when the pass ends. A guest is read by face only, because a guest has no school ID.",
    step: { href: "/dashboard/students", anchor: "new-guest", place: "People" },
  },
  {
    id: "edit-person",
    keywords: ["edit", "change a student", "update", "fix a name", "photo", "re enrol"],
    title: "To change a person",
    body: "On People, use the pencil on a row to edit the profile, or the eye to read it. The power button turns access on or off without deleting the record.",
    step: { href: "/dashboard/students", place: "People" },
  },
  {
    id: "today",
    keywords: ["today", "who entered", "entered", "came in", "attendance", "log", "logs"],
    title: "To see who came through",
    body: "Open Access logs. Every read has a green GRANTED or a red DENIED mark and the reason beside it. Change the date range at the top to widen the window.",
    step: { href: "/dashboard/logs", place: "Access logs" },
  },
  {
    id: "denied",
    keywords: ["denied", "deny", "reject", "refused", "failed", "why was"],
    title: "To read a denied gate",
    body: "Each denied read carries its reason, like an unknown face or a pass that has ended. Open Access logs, filter to Denied, and read the reason column.",
    step: { href: "/dashboard/logs", place: "Access logs" },
  },
  {
    id: "export",
    keywords: ["export", "csv", "download", "spreadsheet", "print", "report", "excel"],
    title: "To take the log away",
    body: "On Access logs, Download CSV gives you a spreadsheet of the rows on screen. Print Report gives a clean page you can sign.",
    step: { href: "/dashboard/logs", place: "Access logs" },
  },
  {
    id: "kiosk",
    keywords: ["kiosk", "online", "offline", "camera", "down", "station", "reading", "reader"],
    title: "To check the gate unit",
    body: "Open Kiosk health. It shows when the kiosk last reported and what state its camera and reader are in. A kiosk reports every 30 seconds.",
    step: { href: "/dashboard/health", place: "Kiosk health" },
  },
  {
    id: "settings",
    keywords: ["setting", "settings", "school name", "name", "brand", "logo", "rule", "rules"],
    title: "To change the school name or a rule",
    body: "Open Settings, change the value, then press Save changes. The kiosk reads the new name on its next sync.",
    step: { href: "/dashboard/settings", anchor: "settings-save", place: "Settings" },
  },
  {
    id: "refresh",
    keywords: ["refresh", "live", "reload", "update the page", "auto"],
    title: "About Auto-refresh",
    body: "On Overview, Auto-refresh rereads the gate every 20 seconds. Turn it off when you want the page to hold still while you read it.",
    step: { href: "/dashboard", place: "Overview" },
  },
  {
    id: "qr",
    keywords: ["qr", "code", "scan code", "school id"],
    title: "About the school ID QR",
    body: "Each student has a school-ID QR. On People, press the QR button on a row to show it. A guest has no QR, because a guest is read by face.",
    step: { href: "/dashboard/students", place: "People" },
  },
  {
    id: "how-it-works",
    keywords: ["how does", "how do i use", "how it works", "work", "gate", "face", "scan"],
    title: "How the gate decides",
    body: "A person holds their school ID to the reader or stands at the camera. The kiosk finds the record, writes a row to the log, and opens the gate only when the record is active and the pass has not ended.",
  },
  {
    id: "confidence",
    keywords: ["confidence", "score", "match", "percent", "percentage"],
    title: "About the match score",
    body: "Every face read stores a match score. The console no longer shows it, because the decision on screen is what matters. The value stays in the database.",
  },
  {
    id: "search",
    keywords: ["search", "shortcut", "keyboard", "hotkey", "command"],
    title: "To move fast",
    body: "Press Ctrl+K, or Cmd+K on a Mac, to open search. Type a page name and press Enter.",
  },
  {
    id: "signout",
    keywords: ["sign out", "signout", "log out", "logout", "leave"],
    title: "To sign out",
    body: "Press the arrow beside your email at the foot of the rail, or type sign out in search.",
  },
];

const SUGGESTIONS = [
  "Where do I enrol a student?",
  "Who came in today?",
  "Is the kiosk online?",
];

const INTRO =
  "Ask me about this console. I know its pages and buttons, and I can take you to the right one and light it up.";

interface Message {
  id: number;
  from: "user" | "guide";
  text: string;
  step?: Step;
}

let messageId = 0;
function nextId() {
  messageId += 1;
  return messageId;
}

function normalize(value: string): string {
  return ` ${value.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim()} `;
}

/** The guide with the most keyword hits wins; a phrase beats a single word. */
function findGuide(question: string): Guide | null {
  const text = normalize(question);
  let best: Guide | null = null;
  let bestScore = 0;
  for (const guide of GUIDES) {
    let score = 0;
    for (const keyword of guide.keywords) {
      if (text.includes(` ${keyword} `)) score += keyword.includes(" ") ? 3 : 1;
      else if (text.includes(keyword)) score += 0.5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = guide;
    }
  }
  return bestScore > 0 ? best : null;
}

function glow(element: HTMLElement) {
  element.scrollIntoView({ block: "center", behavior: "smooth" });
  element.classList.remove("assist-glow");
  // Read a layout value so the animation restarts on a second ask.
  void element.offsetWidth;
  element.classList.add("assist-glow");
  window.setTimeout(() => element.classList.remove("assist-glow"), 3600);
}

function findAnchor(anchor: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-assist="${anchor}"]`);
}

export default function Assistant() {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([
    { id: nextId(), from: "guide", text: INTRO },
  ]);
  /** The answer that is still being written out, one word at a time. */
  const [typing, setTyping] = useState<{ id: number; words: string[]; total: number } | null>(
    null,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  /** An anchor that belongs to the page we are still moving to. */
  const pending = useRef<string | null>(null);

  // A target on another page arrives after the route change. Poll for it for a
  // few seconds, then give up quietly.
  useEffect(() => {
    const anchor = pending.current;
    if (!anchor) return;
    let tries = 0;
    const id = window.setInterval(() => {
      const element = findAnchor(anchor);
      if (element) {
        window.clearInterval(id);
        pending.current = null;
        glow(element);
      } else if (++tries > 24) {
        window.clearInterval(id);
        pending.current = null;
      }
    }, 150);
    return () => window.clearInterval(id);
  }, [pathname]);

  // Pin the view to the last line after each new word. The first frame runs
  // after layout; the second catches a line that wrapped on that same frame,
  // so the reader never has to scroll to see the end of an answer.
  useEffect(() => {
    if (!open) return;
    const node = bodyRef.current;
    if (!node) return;
    let inner = 0;
    const pin = () => {
      node.scrollTop = node.scrollHeight;
    };
    const outer = window.requestAnimationFrame(() => {
      pin();
      inner = window.requestAnimationFrame(pin);
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [messages, open]);

  // The answer lands word by word, like a person at a keyboard: a short pause
  // first, then a steady pace. It is a fixed text, so the words are already
  // known — only the reveal is timed.
  useEffect(() => {
    if (!typing) return;
    if (typing.words.length === 0) {
      setTyping(null);
      return;
    }
    const [word, ...rest] = typing.words;
    const id = window.setTimeout(
      () => {
        setMessages((prev) =>
          prev.map((message) =>
            message.id === typing.id
              ? { ...message, text: message.text ? `${message.text} ${word}` : word }
              : message,
          ),
        );
        setTyping({ id: typing.id, words: rest, total: typing.total });
      },
      typing.words.length === typing.total ? 170 : 38,
    );
    return () => window.clearTimeout(id);
  }, [typing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function goTo(step: Step) {
    setOpen(false);
    if (!step.anchor) {
      router.push(step.href);
      return;
    }
    if (pathname !== step.href) {
      pending.current = step.anchor;
      router.push(step.href);
      return;
    }
    const element = findAnchor(step.anchor);
    if (element) glow(element);
    else pending.current = step.anchor;
  }

  function ask(raw: string) {
    const question = raw.trim();
    if (!question) return;
    setInput("");

    // A new question lands on a half-written answer: finish it first, so no
    // answer stays cut off and no word is repeated.
    if (typing) {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === typing.id
            ? { ...message, text: `${message.text} ${typing.words.join(" ")}`.trim() }
            : message,
        ),
      );
      setTyping(null);
    }

    const guide = findGuide(question);
    const answer = guide
      ? `${guide.title}. ${guide.body}`
      : "I do not know that one yet. I can help with students, guests, the access log, the kiosk, settings and signing out.";
    const words = answer.split(" ");
    const answerId = nextId();

    setMessages((prev) => [
      ...prev,
      { id: nextId(), from: "user", text: question },
      { id: answerId, from: "guide", text: "", step: guide?.step },
    ]);
    setTyping({ id: answerId, words, total: words.length });
    setOpen(true);
  }

  return (
    <>
      <button
        type="button"
        className={`assistant-fab${open ? " is-open" : " is-idle"}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={open ? "Close the guide" : "Open the guide"}
        title="Gate guide"
      >
        {open ? <X className="h-5 w-5" /> : <Compass className="h-5 w-5" />}
      </button>

      {open && (
        <section className="assistant" aria-label="Gate guide">
          <header className="assistant-head">
            <span className="assistant-mark">
              <Compass className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="assistant-title">Gate guide</span>
              <span className="assistant-sub">Answers from this console</span>
            </span>
            <button
              type="button"
              className="assistant-close"
              onClick={() => setOpen(false)}
              aria-label="Close the guide"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="assistant-body" ref={bodyRef}>
            {messages.map((message) => (
              <div key={message.id} className={`assistant-msg is-${message.from}`}>
                <p>
                  {message.text}
                  {typing?.id === message.id && (
                    <span className="assistant-caret" aria-hidden="true" />
                  )}
                </p>
                {message.step && typing?.id !== message.id && (
                  <button
                    type="button"
                    className="assistant-go"
                    onClick={() => goTo(message.step as Step)}
                  >
                    Take me there
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}

            {messages.length < 4 && (
              <div className="assistant-chips">
                {SUGGESTIONS.map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => ask(suggestion)}>
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form
            className="assistant-form"
            onSubmit={(event) => {
              event.preventDefault();
              ask(input);
            }}
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Where do I enrol a student?"
              aria-label="Your question"
            />
            <button type="submit" aria-label="Send" disabled={!input.trim()}>
              <Send className="h-4 w-4" />
            </button>
          </form>
        </section>
      )}
    </>
  );
}
