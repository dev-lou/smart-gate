"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowUpRight, Compass, Send, X } from "lucide-react";

/**
 * The gate guide. It is not a language model: it matches the words you type
 * against a fixed list of answers about this console, then moves you to the
 * screen and lights up the control you asked about. Every answer here is a
 * promise the console can keep, so the guide can never invent a feature.
 */

interface Step {
  /** Route the answer lives on. */
  href: string;
  /** data-assist keys of the controls to light up, when there are any. */
  anchors?: string[];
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
    step: { href: "/dashboard/students", anchors: ["new-enrollment"], place: "People" },
  },
  {
    id: "guest",
    keywords: ["guest", "visitor", "visit", "walk in", "visitor pass", "guest pass"],
    title: "To register a guest",
    body: "Open People, switch to the Guests tab and press New Guest. Take the photos, then enter the name, the purpose, the host and when the pass ends. A guest is read by face only, because a guest has no school ID.",
    step: {
      href: "/dashboard/students?tab=guests",
      anchors: ["new-guest", "tab-guests"],
      place: "People",
    },
  },
  {
    id: "guest-renew",
    keywords: [
      "renew a guest pass",
      "renew guest pass",
      "renew the guest pass",
      "extend a guest pass",
      "guest pass expired",
      "renew a pass",
      "renew",
      "extend the pass",
      "extend a pass",
      "renew the pass",
      "expired pass",
      "pass expired",
      "extend",
    ],
    title: "To renew a guest pass",
    body: "On People, open the Guests tab. Find the guest and press Renew, then pick how long to add. A renewed pass works at the gate at once.",
    step: {
      href: "/dashboard/students?tab=guests",
      anchors: ["tab-guests"],
      place: "People",
    },
  },
  {
    id: "delete-person",
    keywords: ["delete", "remove", "erase", "get rid of"],
    title: "To remove a person",
    body: "On People, the bin on a row deletes the record after you confirm. To stop a person for a day only, turn access off instead, so the log stays whole.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "photos",
    keywords: ["photo", "photos", "picture", "retake", "face photo", "add photos"],
    title: "About the face photos",
    body: "Each profile keeps five photos: front, left, right, up and down. On People, open the person and retake any slot that is dark or blurry. Good light gives the kiosk a better match.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "department",
    keywords: ["department", "course", "filter", "sort", "grade", "section"],
    title: "To filter the roster",
    body: "On People, the department chips narrow the list to one course, and the search box narrows by name or school ID. Grid shows the photos; List shows the columns.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "camera-blocked",
    keywords: [
      "camera blocked",
      "camera is blocked",
      "allow the camera",
      "permission",
      "0 fps",
    ],
    title: "When the camera is blocked",
    body: "Kiosk health shows Last error: camera is blocked. On the tablet, open the kiosk app, press Allow on the camera prompt, then reload the page. The card turns Healthy within a minute.",
    step: { href: "/dashboard/health", anchors: ["health-refresh"], place: "Kiosk health" },
  },
  {
    id: "people",
    keywords: [
      "student list",
      "list of students",
      "find a student",
      "find a person",
      "roster",
      "people",
      "all students",
    ],
    title: "To find a person",
    body: "Open People. The search box filters by name, school ID or department, and the Students and Guests tabs switch the roster. The pencil on a row edits, the eye reads the profile.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "edit-person",
    keywords: [
      "edit",
      "change a student",
      "update",
      "fix a name",
      "photo",
      "re enrol",
      "rename",
      "change the photo",
    ],
    title: "To change a person",
    body: "On People, use the pencil on a row to edit the profile, or the eye to read it. Photos can be retaken in the same dialog.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "access-on-off",
    keywords: [
      "block",
      "disable",
      "deactivate",
      "activate",
      "turn off access",
      "restore access",
      "suspend",
    ],
    title: "To stop or allow access",
    body: "On People, the power button on a row turns access on or off without deleting the record. A blocked person still shows in the log when the gate refuses them.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "time-in-out",
    keywords: [
      "time in",
      "time out",
      "in and out",
      "entered and left",
      "left the campus",
      "dismissal",
      "exit",
    ],
    title: "About time in and time out",
    body: "Gate 01 times people in and Gate 02 times them out. On Access logs each row carries a blue Time in or an amber Time out mark, and the panel above the table pairs both times for each person for the day.",
    step: { href: "/dashboard/logs", anchors: ["logs-search"], place: "Access logs" },
  },
  {
    id: "recent",
    keywords: [
      "recent access activity",
      "recent activity",
      "recent",
      "activity",
      "latest",
      "last reads",
      "live feed",
      "overview",
      "dashboard",
    ],
    title: "Recent access activity",
    body: "Recent access activity is the last six reads, on the Overview page. It shows the name, how the gate read them and how long ago. The View all link opens the full Access logs page.",
    step: { href: "/dashboard", anchors: ["recent-activity"], place: "Overview" },
  },
  {
    id: "today",
    keywords: [
      "today",
      "who entered",
      "entered",
      "came in",
      "attendance",
      "log",
      "logs",
      "access log",
      "records",
    ],
    title: "To see who came through",
    body: "Open Access logs. Every read has a green GRANTED or a red DENIED mark and the reason beside it. Change the date range at the top to widen the window.",
    step: { href: "/dashboard/logs", anchors: ["logs-search"], place: "Access logs" },
  },
  {
    id: "denied",
    keywords: ["denied", "deny", "reject", "refused", "failed", "why was"],
    title: "To read a denied gate",
    body: "Each denied read carries its reason, like an unknown face or a pass that has ended. Open Access logs, press Denied on the filter row, and read the reason column.",
    step: { href: "/dashboard/logs", anchors: ["logs-decision"], place: "Access logs" },
  },
  {
    id: "export",
    keywords: [
      "export",
      "export the logs",
      "export logs",
      "download the logs",
      "csv",
      "download",
      "spreadsheet",
      "print",
      "report",
      "excel",
      "pdf",
    ],
    title: "To take the log away",
    body: "On Access logs, Download CSV gives you a spreadsheet of the rows on screen, and Generate report makes a PDF page you can sign.",
    step: { href: "/dashboard/logs", anchors: ["logs-report", "logs-csv"], place: "Access logs" },
  },
  {
    id: "date-range",
    keywords: ["date", "range", "period", "yesterday", "this week", "last week", "this month"],
    title: "To change the dates",
    body: "On Access logs, the date range sits beside the search box. Today, 7 days and 30 days cover most needs; Custom takes two dates.",
    step: { href: "/dashboard/logs", anchors: ["logs-range"], place: "Access logs" },
  },
  {
    id: "kiosk",
    keywords: [
      "kiosk",
      "online",
      "offline",
      "camera",
      "down",
      "station",
      "reader",
      "gate 01",
      "gate 02",
      "heartbeat",
      "not reporting",
    ],
    title: "To check the gate unit",
    body: "Open Kiosk health. Gate 01 and Gate 02 each have a card. A card says Reporting now with the camera state, the profiles on the tablet, the rows waiting to upload and the last sync. Offline means the tablet has not reported for 90 seconds.",
    step: { href: "/dashboard/health", anchors: ["health-refresh"], place: "Kiosk health" },
  },
  {
    id: "sync",
    keywords: ["sync", "upload", "waiting to upload", "unsynced", "internet", "no internet"],
    title: "About the sync",
    body: "The kiosk keeps reading with no internet and stores the rows on the tablet. Kiosk health shows how many rows wait to upload, and the count drops when the internet returns.",
    step: { href: "/dashboard/health", anchors: ["health-refresh"], place: "Kiosk health" },
  },
  {
    id: "settings",
    keywords: [
      "setting",
      "settings",
      "school name",
      "brand",
      "logo",
      "rule",
      "rules",
      "threshold",
      "policy",
    ],
    title: "To change the school name or a rule",
    body: "Open Settings, change the value, then press Save changes. The kiosk reads the new name on its next sync.",
    step: { href: "/dashboard/settings", anchors: ["settings-save"], place: "Settings" },
  },
  {
    id: "refresh",
    keywords: ["refresh", "auto refresh", "live", "reload", "update the page", "auto"],
    title: "About Auto-refresh",
    body: "On Overview, Auto-refresh rereads the gate every 20 seconds. Turn it off when you want the page to hold still while you read it.",
    step: { href: "/dashboard", place: "Overview" },
  },
  {
    id: "qr",
    keywords: ["qr", "code", "scan code", "school id", "print the code"],
    title: "About the school ID QR",
    body: "Each student has a school-ID QR. On People, press the QR button on a row to show it. A guest has no QR, because a guest is read by face.",
    step: { href: "/dashboard/students", anchors: ["tab-students"], place: "People" },
  },
  {
    id: "counts",
    keywords: [
      "how many",
      "count",
      "number of",
      "entered today",
      "reads today",
      "statistics",
      "stats",
    ],
    title: "About the numbers on Overview",
    body: "Enrolled students counts the active profiles. Reads today counts every read since midnight. Entered today counts people, not reads, and splits students from guests.",
    step: { href: "/dashboard", place: "Overview" },
  },
  {
    id: "student-or-guest",
    keywords: ["difference", "student and guest", "who counts", "guest or student"],
    title: "Student or guest",
    body: "A student has a school ID and a printed QR, and the gate reads the face or the code. A guest has a temporary pass, no school ID and no QR, so the gate reads the face only.",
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
    keywords: ["search", "shortcut", "keyboard", "hotkey", "command", "ctrl k"],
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
  "How do I register a guest?",
  "Where do I find recent access activity?",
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
  /** Show the topic list under this answer. */
  topics?: boolean;
}

let messageId = 0;
function nextId() {
  messageId += 1;
  return messageId;
}

function normalize(value: string): string {
  return ` ${value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

/**
 * The guide with the most keyword hits wins. A phrase beats a single word, and
 * on a tie the longer word wins, so "export the logs" lands on the export
 * answer and not on the plain "logs" one.
 */
function findGuide(question: string): Guide | null {
  const text = normalize(question);
  let best: Guide | null = null;
  let bestScore = 0;
  let bestLongest = 0;
  for (const guide of GUIDES) {
    let score = 0;
    let longest = 0;
    for (const keyword of guide.keywords) {
      if (text.includes(` ${keyword} `)) {
        score += keyword.includes(" ") ? 3 : 1;
        longest = Math.max(longest, keyword.length);
      } else if (text.includes(keyword)) {
        score += 0.5;
        longest = Math.max(longest, keyword.length * 0.5);
      }
    }
    if (score > bestScore || (score === bestScore && score > 0 && longest > bestLongest)) {
      bestScore = score;
      bestLongest = longest;
      best = guide;
    }
  }
  return bestScore > 0 ? best : null;
}

function glow(element: HTMLElement, scroll: boolean) {
  if (scroll) element.scrollIntoView({ block: "center", behavior: "smooth" });
  element.classList.remove("assist-glow");
  // Read a layout value so the animation restarts on a second ask.
  void element.offsetWidth;
  element.classList.add("assist-glow");
  window.setTimeout(() => element.classList.remove("assist-glow"), 3600);
}

function findAnchors(anchors: string[]): HTMLElement[] {
  return anchors
    .map((anchor) => document.querySelector<HTMLElement>(`[data-assist="${anchor}"]`))
    .filter((element): element is HTMLElement => !!element);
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
  /** Anchors that belong to the page we are still moving to. */
  const pending = useRef<string[] | null>(null);

  // A target on another page arrives after the route change, and some pages
  // paint their controls a moment later, so keep looking for a while.
  useEffect(() => {
    const anchors = pending.current;
    if (!anchors) return;
    let tries = 0;
    let scrolled = false;
    const id = window.setInterval(() => {
      const found = findAnchors(anchors);
      if (found.length > 0) {
        window.clearInterval(id);
        pending.current = null;
        found.forEach((element) => {
          glow(element, !scrolled);
          scrolled = true;
        });
      } else if (++tries > 60) {
        window.clearInterval(id);
        pending.current = null;
      }
    }, 200);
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
    const anchors = step.anchors && step.anchors.length > 0 ? step.anchors : null;
    const route = step.href.split("?")[0];
    if (!anchors) {
      router.push(step.href);
      return;
    }
    if (pathname !== route) {
      pending.current = anchors;
      router.push(step.href);
      return;
    }
    if (step.href.includes("?")) router.push(step.href);
    const found = findAnchors(anchors);
    if (found.length > 0) {
      let scrolled = false;
      found.forEach((element) => {
        glow(element, !scrolled);
        scrolled = true;
      });
    } else {
      pending.current = anchors;
    }
  }

  /** Write one answer out, word by word. */
  function deliver(guide: Guide | null, question: string) {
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

    const answer = guide
      ? `${guide.title}. ${guide.body}`
      : "I do not have an answer for that one. Pick a topic below, or ask about students, guests, the access log, time in and time out, the kiosk, or settings.";
    const words = answer.split(" ");
    const answerId = nextId();

    setMessages((prev) => [
      ...prev,
      { id: nextId(), from: "user", text: question },
      { id: answerId, from: "guide", text: "", step: guide?.step, topics: !guide },
    ]);
    setTyping({ id: answerId, words, total: words.length });
    setOpen(true);
  }

  function ask(raw: string) {
    const question = raw.trim();
    if (!question) return;
    setInput("");
    deliver(findGuide(question), question);
  }

  function askGuide(guide: Guide) {
    setInput("");
    deliver(guide, guide.title.replace(/^To /, "").replace(/^About /, ""));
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
                    <span className="assistant-go-place">{message.step.place}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
                {message.topics && typing?.id !== message.id && (
                  <div className="assistant-topics">
                    {GUIDES.slice(0, 6).map((guide) => (
                      <button key={guide.id} type="button" onClick={() => askGuide(guide)}>
                        {guide.title}
                      </button>
                    ))}
                  </div>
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
              placeholder="Where do I find recent access activity?"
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
