import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  collectInteractiveThemePayload,
  injectInteractiveThemeBridge,
  INTERACTIVE_THEME_SYNC_MSG,
} from "@/lib/themeEngine";
import { useSettingsStore } from "@/stores/settingsStore";

interface AutoHeightIframeProps {
  title: string;
  html: string;
  minHeight?: number;
  maxHeight?: number;
  className?: string;
}

const HEIGHT_MSG_TYPE = "organon-iframe-height";

function injectAutoHeightBridge(rawHtml: string, frameId: string, maxHeight: number): string {
  const safeId = JSON.stringify(frameId);
  const snippet = `<style data-organon-autoheight>
html, body {
  height: auto !important;
  min-height: 0 !important;
  box-sizing: border-box;
}
</style>
<script data-organon-autoheight>
(function () {
  var FRAME_ID = ${safeId};
  var MAX_H = ${maxHeight};
  var lastSent = 0;
  var rafId = 0;

  function computeHeight() {
    var body = document.body;
    var docEl = document.documentElement;
    if (!body || !docEl) return 0;
    var cs = window.getComputedStyle(body);
    var padBottom = parseFloat(cs.paddingBottom || "0") || 0;
    var marginBottom = parseFloat(cs.marginBottom || "0") || 0;
    var maxChildBottom = 0;
    var children = body.children;
    for (var i = 0; i < children.length; i++) {
      var el = children[i];
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      var rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > maxChildBottom) {
        maxChildBottom = rect.bottom;
      }
    }
    var byChildren = Math.ceil(maxChildBottom + padBottom + marginBottom);
    var byBody = Math.ceil(body.scrollHeight || 0);
    var byOffset = Math.ceil(body.offsetHeight || 0);
    return Math.max(byChildren, byBody, byOffset);
  }

  function publish() {
    rafId = 0;
    var h = computeHeight();
    if (!h) return;
    var overflow = h > MAX_H ? "auto" : "hidden";
    if (document.documentElement) document.documentElement.style.overflowY = overflow;
    if (document.body) document.body.style.overflowY = overflow;
    if (Math.abs(h - lastSent) >= 2) {
      lastSent = h;
      try {
        window.parent.postMessage(
          { type: "${HEIGHT_MSG_TYPE}", frameId: FRAME_ID, height: h },
          "*"
        );
      } catch (e) {}
    }
  }

  function schedule() {
    if (!rafId) rafId = window.requestAnimationFrame(publish);
  }

  window.addEventListener("load", function () {
    schedule();
    setTimeout(schedule, 120);
    setTimeout(schedule, 400);
  });
  window.addEventListener("resize", schedule);

  if (document.readyState === "complete" || document.readyState === "interactive") {
    schedule();
  } else {
    document.addEventListener("DOMContentLoaded", schedule);
  }

  try {
    var ro = new ResizeObserver(schedule);
    if (document.body) ro.observe(document.body);
  } catch (e) {}

  try {
    var mo = new MutationObserver(schedule);
    if (document.body) {
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class", "open", "hidden"],
      });
    }
  } catch (e) {}
})();
</script>`;

  if (/<\/body>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/body>/i, `${snippet}\n</body>`);
  }
  if (/<\/html>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/html>/i, `${snippet}\n</html>`);
  }
  return `${rawHtml}\n${snippet}`;
}

function AutoHeightIframeInner({
  title,
  html,
  minHeight = 240,
  maxHeight = 3200,
  className = "",
}: AutoHeightIframeProps) {
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number>(Math.max(minHeight, 420));
  const appearance = useSettingsStore((s) => s.settings.appearance);

  const themePayload = useMemo(
    () => collectInteractiveThemePayload(appearance),
    [appearance]
  );
  const initialThemeRef = useRef(themePayload);
  initialThemeRef.current = themePayload;

  // Inject initial theme snapshot + auto-height bridge ONLY when html changes
  // so switching themes updates CSS variables live without reloading widget state.
  const enhancedSrcDoc = useMemo(() => {
    const withTheme = injectInteractiveThemeBridge(html, initialThemeRef.current);
    return injectAutoHeightBridge(withTheme, frameId, maxHeight);
  }, [html, frameId, maxHeight]);

  const postThemeToIframe = useCallback(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: INTERACTIVE_THEME_SYNC_MSG, ...themePayload },
        "*"
      );
    } catch {
      // ignore cross-frame errors
    }
  }, [themePayload]);

  useEffect(() => {
    postThemeToIframe();
  }, [postThemeToIframe]);

  useEffect(() => {
    const onMessage = (evt: MessageEvent) => {
      const data = evt.data as { type?: string; frameId?: string; height?: number } | null;
      if (!data || data.type !== HEIGHT_MSG_TYPE || data.frameId !== frameId) return;
      const reported = Number(data.height);
      if (!Number.isFinite(reported) || reported <= 0) return;
      // Add a small 14px buffer so tight margins never trigger an inner vertical scrollbar
      const next = Math.max(minHeight, Math.min(maxHeight, Math.ceil(reported) + 14));
      setHeight((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameId, minHeight, maxHeight]);

  return (
    <div
      className={`w-full overflow-hidden transition-[height] duration-150 ${className}`}
      style={{ height, background: "var(--org-surface)" }}
    >
      <iframe
        ref={iframeRef}
        title={title}
        srcDoc={enhancedSrcDoc}
        onLoad={postThemeToIframe}
        sandbox="allow-scripts"
        className="w-full h-full border-0 block"
      />
    </div>
  );
}

export const AutoHeightIframe = React.memo(
  AutoHeightIframeInner,
  (prev, next) =>
    prev.html === next.html &&
    prev.title === next.title &&
    prev.minHeight === next.minHeight &&
    prev.maxHeight === next.maxHeight &&
    prev.className === next.className
);
