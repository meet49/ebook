"use client";

import { useEffect, useRef } from "react";

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

const SCRIPT_ID = "adsbygoogle-js";

/**
 * One Google AdSense display ad. Google's script is loaded only by pages that show an ad, and is
 * added by hand because next/script puts an attribute on it that AdSense rejects.
 *
 * The label and spacing appear only once Google has filled the ad, so an ad blocker, or Google
 * having nothing to show, leaves no empty box. The <ins> itself must stay visible from the
 * start: AdSense measures its width to choose an ad size.
 */
export function AdSenseUnit({ publisherId, slotId, label }: { publisherId: string; slotId: string; label: string }) {
  const requested = useRef(false);

  useEffect(() => {
    // Each <ins> may be requested only once (React runs effects twice in development).
    if (requested.current) return;
    requested.current = true;
    if (!document.getElementById(SCRIPT_ID)) {
      const script = document.createElement("script");
      script.id = SCRIPT_ID;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${publisherId}`;
      document.head.appendChild(script);
    }
    (window.adsbygoogle ??= []).push({});
  }, [publisherId]);

  return (
    <aside aria-label={label} className="group mx-auto w-full max-w-6xl px-4 has-[ins[data-ad-status=filled]]:pt-20 sm:px-6">
      <p className="text-muted-foreground mb-2 hidden text-center text-xs group-has-[ins[data-ad-status=filled]]:block">{label}</p>
      <ins
        className="adsbygoogle data-[ad-status=unfilled]:hidden!"
        style={{ display: "block" }}
        data-ad-client={publisherId}
        data-ad-slot={slotId}
        data-ad-format="auto"
        data-full-width-responsive="true"
      />
    </aside>
  );
}
