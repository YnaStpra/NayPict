"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  FolderHeart,
  Image as ImageIcon,
  MapPin,
  Loader2,
  Eye,
  EyeOff,
  RotateCw,
} from "lucide-react";
import { NaypictLogo } from "@/components/icons/naypict-logo";
import { type PhotoVo } from "@/server/entity/vo/photo";
import { photoLandingList } from "@/request/photo";
import { saveOfflineCatalog } from "@/lib/offline-catalog";
import { markThumbnailLoaded } from "@/components/photo/photo-card";

const InfiniteGallery = dynamic(
  () =>
    import("@/components/gallery/infinite-gallery").then(
      (mod) => mod.InfiniteGallery,
    ),
  { ssr: false },
);

interface LandingClientProps {
  initialPhotos: PhotoVo[];
  initialTotal?: number;
}

export function LandingClient({
  initialPhotos,
  initialTotal,
}: LandingClientProps) {
  const router = useRouter();
  const [photos, setPhotos] = useState<PhotoVo[]>(initialPhotos || []);
  const [totalMediaCount, setTotalMediaCount] = useState(
    initialTotal ?? initialPhotos.length,
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [navigatingTarget, setNavigatingTarget] = useState<string | null>(null);
  const [isZenMode, setIsZenMode] = useState(false);
  const [viewportTier, setViewportTier] = useState<
    "mobile" | "tablet" | "desktop"
  >("desktop");

  useEffect(() => {
    const handlePageShow = () => setNavigatingTarget(null);
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // Responsive canvas sizing across Mobile (<640px), Tablet (640-1024px), Desktop (>1024px)
  useEffect(() => {
    const syncTier = () => {
      const w = window.innerWidth;
      setViewportTier(w < 640 ? "mobile" : w < 1024 ? "tablet" : "desktop");
    };
    syncTier();
    window.addEventListener("resize", syncTier);
    return () => window.removeEventListener("resize", syncTier);
  }, []);

  // Seed gallery catalog cache and warm thumbnail memory cache
  useEffect(() => {
    if (photos && photos.length > 0) {
      saveOfflineCatalog(photos, totalMediaCount);
      photos.forEach((photo) => {
        const src = photo.thumbnail || photo.preview || photo.key;
        if (src) {
          markThumbnailLoaded(src);
        }
      });
    }
  }, [photos, totalMediaCount]);

  const handlePhotoClick = useCallback(
    (index: number, photo?: PhotoVo) => {
      if (photo?.photoId) {
        router.push(`/photos?photoId=${photo.photoId}`);
      }
    },
    [router],
  );

  // Handle direct photo share URL redirect (e.g. /?photoId=123 -> /photos?photoId=123)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const photoId = new URLSearchParams(window.location.search).get(
        "photoId",
      );
      if (photoId) {
        router.replace(`/photos?photoId=${photoId}`);
      }
    }
  }, [router]);

  const fetchLandingPhotos = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    photoLandingList(70)
      .then((res) => {
        if (res?.list) {
          setPhotos(res.list);
          setTotalMediaCount(res.total ?? res.list.length);
        }
      })
      .catch((err) => {
        console.error("[Landing] Failed to fetch gallery photos:", err);
        setLoadError(true);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (initialPhotos && initialPhotos.length > 0) return;
    fetchLandingPhotos();
  }, [initialPhotos, fetchLandingPhotos]);

  // Keyboard shortcut listener: 'Z' toggles Zen mode, 'Escape' exits Zen mode
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "Escape" && isZenMode) {
        setIsZenMode(false);
      } else if (
        (e.key === "z" || e.key === "Z") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        setIsZenMode((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isZenMode]);

  const displayPhotos = useMemo(() => {
    const list = photos.length > 0 ? photos : initialPhotos;
    return list.filter((p) => !p.type?.startsWith("video/"));
  }, [photos, initialPhotos]);

  const gallerySizing =
    viewportTier === "mobile"
      ? { density: 10, imageWidth: 128, imageHeight: 128 }
      : viewportTier === "tablet"
        ? { density: 12, imageWidth: 152, imageHeight: 152 }
        : { density: 15, imageWidth: 175, imageHeight: 175 };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="relative w-full min-h-[100dvh] overflow-x-clip bg-black select-none"
    >
      {/* Interactive Full-Screen Canvas Background */}
      <div className="fixed inset-0 z-0">
        {displayPhotos.length > 0 ? (
          <InfiniteGallery
            photos={displayPhotos}
            onPhotoClick={handlePhotoClick}
            density={gallerySizing.density}
            imageWidth={gallerySizing.imageWidth}
            imageHeight={gallerySizing.imageHeight}
            rounded={10}
            driftAmount={14}
            dragSpeed={18}
            friction={10}
            className="w-full h-full cursor-grab active:cursor-grabbing touch-none"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 px-6 text-center">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-neutral-300">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                <span>Loading gallery canvas...</span>
              </div>
            ) : loadError ? (
              <div className="flex flex-col items-center gap-2">
                <p className="text-sm text-neutral-200">
                  Unable to load gallery photos.
                </p>
                <button
                  type="button"
                  onClick={fetchLandingPhotos}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 py-2 text-xs font-medium text-black hover:bg-neutral-200 cursor-pointer"
                >
                  <RotateCw className="size-3.5" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            ) : (
              <p className="text-sm text-neutral-300">
                No public photos available yet.
              </p>
            )}
          </div>
        )}

        {/* Depth Vignette Mask (no blur over canvas so frames stay crisp) */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-black/65 pointer-events-none" />

        {/* Top-Left Scrim behind editorial typography */}
        <div
          className="pointer-events-none absolute top-0 left-0 w-full max-w-[700px] h-[520px] z-10"
          style={{
            background:
              "radial-gradient(ellipse 90% 85% at 0% 0%, rgba(0, 0, 0, 0.90) 0%, rgba(0, 0, 0, 0.65) 45%, rgba(0, 0, 0, 0.25) 75%, transparent 100%)",
          }}
        />
      </div>

      {/* Top Region */}
      <header
        className={`fixed top-0 inset-x-0 z-20 px-3.5 sm:px-6 md:px-8 flex flex-wrap items-start justify-between gap-3 pointer-events-none transition-all duration-300 ease-out ${
          isZenMode
            ? "opacity-0 -translate-y-4 pointer-events-none"
            : "opacity-100 translate-y-0"
        }`}
        style={{
          paddingTop: "max(0.875rem, env(safe-area-inset-top, 0.875rem))",
          paddingLeft: "max(0.875rem, env(safe-area-inset-left, 0.875rem))",
          paddingRight: "max(0.875rem, env(safe-area-inset-right, 0.875rem))",
        }}
      >
        {/* Top-Left: Brand Identity & Headline */}
        <div className="pointer-events-auto flex flex-col items-start gap-2.5 sm:gap-3.5 max-w-sm sm:max-w-md lg:max-w-lg">
          <div className="flex items-center gap-2 sm:gap-2.5 text-white">
            <div className="size-6 sm:size-7 rounded-md bg-black/85 flex items-center justify-center p-1 border border-white/20 flex-shrink-0">
              <NaypictLogo className="size-full text-white" strokeWidth={18} />
            </div>
            <span className="text-sm sm:text-base font-medium tracking-tight text-white">
              NayPict
            </span>
          </div>

          <div className="space-y-1 sm:space-y-1.5">
            <h1 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-semibold tracking-tight text-white leading-[1.08] [text-shadow:_0_2px_12px_rgba(0,0,0,0.95)]">
              Personal Photo &amp;
              <br />
              <span className="text-neutral-200 font-normal">
                Video Archive
              </span>
            </h1>
            <p className="text-xs sm:text-sm text-neutral-200 font-normal leading-relaxed max-w-[290px] sm:max-w-sm md:max-w-md pt-0.5 [text-shadow:_0_1px_8px_rgba(0,0,0,0.95)]">
              Browse the gallery canvas. Select any frame to view the full
              image.
            </p>
          </div>
        </div>

        {/* Top-Right Item Counter */}
        {totalMediaCount > 0 && (
          <div
            data-dark-surface="true"
            className="pointer-events-auto flex items-center px-3 py-1.5 rounded-full bg-black/85 border border-white/20 text-neutral-100 text-xs font-mono tabular-nums flex-shrink-0"
          >
            <span>{totalMediaCount.toLocaleString()} items</span>
          </div>
        )}
      </header>

      {/* Bottom Floating Navigation Dock */}
      <div
        className={`fixed bottom-0 inset-x-0 z-20 px-3.5 sm:px-6 md:px-8 flex justify-center pointer-events-none transition-all duration-300 ease-out ${
          isZenMode
            ? "opacity-0 translate-y-6 pointer-events-none"
            : "opacity-100 translate-y-0"
        }`}
        style={{
          paddingBottom: "max(1rem, env(safe-area-inset-bottom, 1rem))",
          paddingLeft: "max(0.875rem, env(safe-area-inset-left, 0.875rem))",
          paddingRight: "max(0.875rem, env(safe-area-inset-right, 0.875rem))",
        }}
      >
        <nav
          aria-label="Main gallery navigation"
          data-dark-surface="true"
          className="pointer-events-auto flex items-center gap-2 p-1.5 md:p-2 rounded-2xl md:rounded-full bg-black/85 backdrop-blur-xl border border-white/20 shadow-[0_16px_40px_rgba(0,0,0,0.85)] max-w-full overflow-x-auto no-scrollbar"
        >
          {/* Primary Action: Open Gallery */}
          <Link
            href="/photos"
            prefetch={true}
            onClick={() => setNavigatingTarget("/photos")}
            className={`group relative flex items-center justify-center gap-2 min-h-[44px] px-4 sm:px-5 py-2 rounded-xl md:rounded-full bg-white text-black font-medium text-xs sm:text-sm hover:bg-neutral-200 active:scale-[0.98] transition-[background-color,opacity,transform] duration-150 cursor-pointer ${
              navigatingTarget && navigatingTarget !== "/photos"
                ? "opacity-60 pointer-events-none"
                : ""
            } ${navigatingTarget === "/photos" ? "ring-2 ring-white/50 bg-white/90 pointer-events-none" : ""}`}
          >
            <ImageIcon
              className="size-4 stroke-[1.5] text-black flex-shrink-0"
              aria-hidden="true"
            />
            <span className="tracking-tight whitespace-nowrap">
              <span className="inline sm:hidden">Gallery</span>
              <span className="hidden sm:inline">Open Gallery</span>
            </span>
            {navigatingTarget === "/photos" && (
              <Loader2
                className="size-3.5 animate-spin text-black"
                aria-hidden="true"
              />
            )}
          </Link>

          {/* Secondary Action: Albums */}
          <Link
            href="/albums"
            prefetch={true}
            onClick={() => setNavigatingTarget("/albums")}
            className={`group flex items-center justify-center gap-2 min-h-[44px] px-3.5 sm:px-4 py-2 rounded-xl md:rounded-full text-neutral-200 hover:text-white hover:bg-white/10 active:bg-white/15 text-xs sm:text-sm font-medium transition-colors duration-150 cursor-pointer ${
              navigatingTarget && navigatingTarget !== "/albums"
                ? "opacity-60 pointer-events-none"
                : ""
            } ${navigatingTarget === "/albums" ? "bg-white/15 text-white pointer-events-none" : ""}`}
          >
            <FolderHeart
              className="size-4 stroke-[1.5] text-neutral-200 group-hover:text-white transition-colors flex-shrink-0"
              aria-hidden="true"
            />
            <span className="whitespace-nowrap">Albums</span>
            {navigatingTarget === "/albums" && (
              <Loader2
                className="size-3.5 animate-spin text-white"
                aria-hidden="true"
              />
            )}
          </Link>

          {/* Secondary Action: Map */}
          <Link
            href="/map"
            prefetch={true}
            onClick={() => setNavigatingTarget("/map")}
            className={`group flex items-center justify-center gap-2 min-h-[44px] px-3.5 sm:px-4 py-2 rounded-xl md:rounded-full text-neutral-200 hover:text-white hover:bg-white/10 active:bg-white/15 text-xs sm:text-sm font-medium transition-colors duration-150 cursor-pointer ${
              navigatingTarget && navigatingTarget !== "/map"
                ? "opacity-60 pointer-events-none"
                : ""
            } ${navigatingTarget === "/map" ? "bg-white/15 text-white pointer-events-none" : ""}`}
          >
            <MapPin
              className="size-4 stroke-[1.5] text-neutral-200 group-hover:text-white transition-colors flex-shrink-0"
              aria-hidden="true"
            />
            <span className="whitespace-nowrap">Map</span>
            {navigatingTarget === "/map" && (
              <Loader2
                className="size-3.5 animate-spin text-white"
                aria-hidden="true"
              />
            )}
          </Link>

          <div className="w-px h-5 bg-white/20" aria-hidden="true" />

          {/* Zen Mode Button */}
          <button
            type="button"
            onClick={() => setIsZenMode(true)}
            title="Hide controls (Z or Esc)"
            aria-label="Hide navigation controls"
            className="size-11 min-w-[44px] min-h-[44px] rounded-xl md:rounded-full text-neutral-300 hover:text-white hover:bg-white/10 active:bg-white/15 transition-colors duration-150 flex items-center justify-center cursor-pointer flex-shrink-0"
          >
            <Eye className="size-4 stroke-[1.5]" aria-hidden="true" />
          </button>
        </nav>
      </div>

      {/* Zen Mode Exit Controller */}
      {isZenMode && (
        <div
          className="fixed top-0 inset-x-0 z-30 flex justify-center pointer-events-none animate-in fade-in duration-300"
          style={{
            paddingTop: "max(1.25rem, env(safe-area-inset-top, 1.25rem))",
          }}
        >
          <button
            type="button"
            data-dark-surface="true"
            onClick={() => setIsZenMode(false)}
            aria-label="Restore navigation controls"
            className="pointer-events-auto flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-full bg-black/90 hover:bg-black border border-white/20 text-white text-xs font-medium shadow-lg transition-[background-color,transform] duration-150 active:scale-97 cursor-pointer"
          >
            <EyeOff className="size-3.5 text-neutral-300" aria-hidden="true" />
            <span>Show Navigation</span>
            <span className="hidden sm:inline-block text-[10px] text-neutral-300 font-mono border border-white/20 px-1.5 py-0.5 rounded">
              Esc
            </span>
          </button>
        </div>
      )}
    </main>
  );
}
