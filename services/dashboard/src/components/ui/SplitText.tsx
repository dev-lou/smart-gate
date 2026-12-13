"use client";

import { Fragment, type CSSProperties } from "react";

/**
 * A heading whose letters rise out of their own line, as the reference
 * dashboard does it: every word is a hidden box, every letter starts below
 * it and climbs into place, one after the other.
 *
 * The plain text stays on the element as its label, so a screen reader reads
 * one sentence and not a hundred letters.
 */
export default function SplitText({
  text,
  className = "",
  as: Tag = "span",
}: {
  text: string;
  className?: string;
  as?: "span" | "h1" | "h2" | "p";
}) {
  const words = text.split(" ");
  let letter = 0;

  return (
    <Tag className={className} aria-label={text}>
      {words.map((word, wordIndex) => (
        <Fragment key={`${word}-${wordIndex}`}>
          <span className="split-word" aria-hidden="true">
            {Array.from(word).map((character, characterIndex) => {
              const index = letter;
              letter += 1;
              return (
                <span
                  className="split-ch"
                  key={`${character}-${characterIndex}`}
                  style={{ "--i": index } as CSSProperties}
                >
                  {character}
                </span>
              );
            })}
          </span>
          {/* A non-breaking space keeps the words apart, and keeps the
              heading readable when someone copies it. */}
          {wordIndex < words.length - 1 ? <span aria-hidden="true">&nbsp;</span> : null}
        </Fragment>
      ))}
    </Tag>
  );
}
