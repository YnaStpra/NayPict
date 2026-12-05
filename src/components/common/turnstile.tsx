/* eslint-disable react-hooks/set-state-in-effect */
"use client";

import { useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement | string,
        options: {
          sitekey: string;
          callback?: (token: string) => void;
          "error-callback"?: () => void;
          "expired-callback"?: () => void;
          theme?: "light" | "dark" | "auto";
          size?: "normal" | "compact" | "flexible";
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

interface TurnstileProps {
  onVerify: (token: string) => void;
  onExpire?: () => void;
  className?: string;
}

// Render Cloudflare Turnstile bot verification widget if site key is configured.
export function Turnstile({ onVerify, onExpire, className }: TurnstileProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  const [isScriptReady, setIsScriptReady] = useState<boolean>(() => {
    return typeof window !== "undefined" && Boolean(window.turnstile);
  });
  const [widgetError, setWidgetError] = useState<string | null>(null);

  useEffect(() => {
    if (!siteKey || typeof window === "undefined") return;

    if (window.turnstile) {
      setIsScriptReady(true);
      return;
    }

    const scriptId = "cf-turnstile-script";
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    const handleLoad = () => {
      setWidgetError(null);
      setIsScriptReady(true);
    };
    const handleError = () => {
      setWidgetError("Verification widget failed to load. Check your connection and reload.");
    };

    if (!script) {
      script = document.createElement("script");
      script.id = scriptId;
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.addEventListener("load", handleLoad);
      script.addEventListener("error", handleError);
      document.head.appendChild(script);
    } else {
      script.addEventListener("load", handleLoad);
      script.addEventListener("error", handleError);
    }

    return () => {
      script?.removeEventListener("load", handleLoad);
      script?.removeEventListener("error", handleError);
    };
  }, [siteKey]);

  useEffect(() => {
    if (!siteKey || !isScriptReady || !containerRef.current || !window.turnstile) return;

    // Clean up any existing widget before re-rendering
    if (widgetIdRef.current) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {}
      widgetIdRef.current = null;
    }

    try {
      const widgetId = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        callback: (token: string) => {
          setWidgetError(null);
          onVerify(token);
        },
        "expired-callback": () => {
          onExpire?.();
        },
        "error-callback": () => {
          setWidgetError("Verification could not be completed. Please retry.");
          onExpire?.();
        },
        theme: "auto",
        size: "flexible",
      });
      widgetIdRef.current = widgetId;
    } catch (err) {
      console.warn("[TURNSTILE] Failed to render Turnstile widget:", err);
      setWidgetError("Verification widget failed to initialize.");
    }

    return () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {}
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, isScriptReady, onVerify, onExpire]);

  // If no Turnstile site key is configured in env, render nothing (graceful dev bypass)
  if (!siteKey) {
    return null;
  }

  return (
    <div className={className ?? "my-2 min-h-[65px] flex flex-col items-center justify-center gap-1"}>
      {widgetError ? (
        <p role="alert" className="text-xs text-destructive text-center">
          {widgetError}
        </p>
      ) : !isScriptReady ? (
        <span className="text-xs text-muted-foreground">Loading verification...</span>
      ) : null}
      <div ref={containerRef} className="w-full flex justify-center" />
    </div>
  );
}
