"use client"

import { useEffect, useRef, useState, useCallback, useMemo } from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { toast } from "sonner"

const PhotoViewer = dynamic(
  () => import("@/components/photo/photo-viewer").then((mod) => mod.PhotoViewer),
  { ssr: false }
)
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Expand,
  ExternalLink,
  Filter,
  FolderArchive,
  Globe,
  Image as ImageIcon,
  Images,
  Layers,
  ListFilter,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react"
import type * as LType from "leaflet"
import "leaflet/dist/leaflet.css"

import { photoMapList, photoUntaggedList } from "@/request/photo"
import { type PhotoVo } from "@/server/entity/vo/photo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatRelativeTime, parseTime } from "@/lib/date"
import { getThumbHashUrl } from "@/lib/thumb-hash"
import { toProxyMediaUrl } from "@/lib/url"
import { useLocale } from "next-intl"
import { useApp } from "@/app/provider"
import { UserTypeEnum } from "@/server/enums/user-enum"
import { useUserLocation } from "@/hooks/use-user-location"
import { calculateDistance, formatDistance, getDirectionsUrl, getStreetViewUrl } from "@/lib/geo"
import { useModalBackHandler } from "@/hooks/use-modal-back-handler"
import { UntaggedPhotosDialog } from "@/components/map/untagged-photos-dialog"
import { AllSpotsDialog } from "@/components/map/all-spots-dialog"
import { LocationPermissionGuideDialog } from "@/components/map/location-permission-guide-dialog"
import { PhotoBatchEditDialog } from "@/components/photo/photo-batch-edit-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export interface GeoSpot {
  id: string
  latitude: number
  longitude: number
  photos: PhotoVo[]
}

export interface MapClusterMarker {
  id: string
  latitude: number
  longitude: number
  spots: GeoSpot[]
  photos: PhotoVo[]
  isMultiLocation: boolean
}

export type MapStyleKey =
  | "google-streets"
  | "google-hybrid"
  | "google-terrain"
  | "osm-standard"
  | "carto-light"
  | "carto-dark"

export interface MapStyleOption {
  key: MapStyleKey
  label: string
  subtitle: string
  icon: string
  badge: string
  tileUrl: string
  subdomains: string | string[]
  maxZoom: number
}

export const MAP_STYLE_OPTIONS: MapStyleOption[] = [
  {
    key: "google-streets",
    label: "Google Streets",
    subtitle: "Official Google Maps streets & buildings",
    icon: "🗺️",
    badge: "Popular",
    tileUrl: "https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}",
    subdomains: ["0", "1", "2", "3"],
    maxZoom: 20,
  },
  {
    key: "google-hybrid",
    label: "Satellite Hybrid",
    subtitle: "High-resolution satellite view with street labels",
    icon: "🛰️",
    badge: "Satellite",
    tileUrl: "https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
    subdomains: ["0", "1", "2", "3"],
    maxZoom: 20,
  },
  {
    key: "google-terrain",
    label: "Terrain & Relief",
    subtitle: "Topography, mountain contours & elevation data",
    icon: "⛰️",
    badge: "Topography",
    tileUrl: "https://mt{s}.google.com/vt/lyrs=p&x={x}&y={y}&z={z}",
    subdomains: ["0", "1", "2", "3"],
    maxZoom: 20,
  },
  {
    key: "osm-standard",
    label: "OpenStreetMap",
    subtitle: "Global open community crowdsourced mapping",
    icon: "🌐",
    badge: "Open",
    tileUrl: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    subdomains: ["a", "b", "c"],
    maxZoom: 19,
  },
  {
    key: "carto-light",
    label: "Light Minimal",
    subtitle: "Clean & smooth monochrome aesthetic (Voyager)",
    icon: "☀️",
    badge: "Light",
    tileUrl: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
    subdomains: "abcd",
    maxZoom: 19,
  },
  {
    key: "carto-dark",
    label: "Dark Mode",
    subtitle: "High-contrast dark night mode (CartoDB)",
    icon: "🌙",
    badge: "Dark",
    tileUrl: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
    subdomains: "abcd",
    maxZoom: 19,
  },
]

// Calculate geographical distance in kilometers using Haversine formula
function getDistanceInKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371 // Radius of earth in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

// 1. Group photos that are physically co-located at the EXACT same spot (<= 8 meters, e.g. burst/batch geotag)
// and sort custom chosen cover photo to the front of the spot array
function groupExactGeoSpots(
  photos: PhotoVo[],
  maxDistanceKm = 0.008,
  covers: Record<string, string> = {}
): GeoSpot[] {
  const spots: GeoSpot[] = []

  for (const photo of photos) {
    if (
      typeof photo.latitude !== "number" ||
      typeof photo.longitude !== "number" ||
      isNaN(photo.latitude) ||
      isNaN(photo.longitude)
    ) {
      continue
    }

    const matched = spots.find(
      (s) => getDistanceInKm(photo.latitude!, photo.longitude!, s.latitude, s.longitude) <= maxDistanceKm
    )

    if (matched) {
      matched.photos.push(photo)
    } else {
      spots.push({
        id: photo.photoId,
        latitude: photo.latitude,
        longitude: photo.longitude,
        photos: [photo],
      })
    }
  }

  // If a custom cover photo is configured for this spot, sort it to the front (index 0)
  spots.forEach((spot) => {
    const key = `${spot.latitude.toFixed(5)}_${spot.longitude.toFixed(5)}`
    const coverPhotoId = covers[key] || covers[spot.id]
    if (coverPhotoId) {
      const coverIdx = spot.photos.findIndex((p) => p.photoId === coverPhotoId)
      if (coverIdx > 0) {
        const [coverPhoto] = spot.photos.splice(coverIdx, 1)
        spot.photos.unshift(coverPhoto)
      }
    }
  })

  return spots
}

// 2. Compute dynamic screen-level clusters based on current map zoom and pixel collision distance with Viewport Bounding-Box Virtualization
function computeScreenClusters(
  spots: GeoSpot[],
  map: LType.Map,
  basePixelRadius = 44
): MapClusterMarker[] {
  if (!spots.length) return []

  // Dynamic Viewport Cluster Resolution: Adapt collision radius based on zoom level to minimize DOM nodes on world view
  const zoom = map.getZoom()
  const pixelRadius = zoom < 6 ? 64 : zoom < 10 ? 52 : zoom > 14 ? 32 : basePixelRadius

  // Viewport Virtualization: Filter spots within active bounding box (+25% margin for smooth panning)
  // This drastically eliminates O(N^2) pixel distance collision calculations for off-screen markers.
  const bounds = map.getBounds().pad(0.25)
  const visibleSpots = spots.filter((s) => bounds.contains([s.latitude, s.longitude]))

  const clusters: MapClusterMarker[] = []
  const visited = new Set<string>()

  for (let i = 0; i < visibleSpots.length; i++) {
    const spot = visibleSpots[i]
    if (visited.has(spot.id)) continue

    const pA = map.latLngToLayerPoint([spot.latitude, spot.longitude])
    const clusterSpots: GeoSpot[] = [spot]
    visited.add(spot.id)

    for (let j = i + 1; j < visibleSpots.length; j++) {
      const other = visibleSpots[j]
      if (visited.has(other.id)) continue

      const pB = map.latLngToLayerPoint([other.latitude, other.longitude])
      const dist = Math.hypot(pA.x - pB.x, pA.y - pB.y)

      if (dist <= pixelRadius) {
        visited.add(other.id)
        clusterSpots.push(other)
      }
    }

    const allPhotos = clusterSpots.flatMap((s) => s.photos)
    const isMultiLocation = clusterSpots.length > 1

    // For single spots, preserve exact geographic coordinate.
    // For multi-spot clusters, center marker at geographical centroid.
    const avgLat = clusterSpots.reduce((sum, s) => sum + s.latitude, 0) / clusterSpots.length
    const avgLon = clusterSpots.reduce((sum, s) => sum + s.longitude, 0) / clusterSpots.length

    clusters.push({
      id: spot.id,
      latitude: isMultiLocation ? avgLat : spot.latitude,
      longitude: isMultiLocation ? avgLon : spot.longitude,
      spots: clusterSpots,
      photos: allPhotos,
      isMultiLocation,
    })
  }

  return clusters
}

// Create a resilient Leaflet TileLayer that rotates through subdomains upon tile error,
// retries with exponential backoff and cache-busting, and gracefully falls back to high-availability CDN.
function createResilientTileLayer(
  L: any,
  styleOption: MapStyleOption
): LType.TileLayer {
  const ResilientTileLayer = L.TileLayer.extend({
    createTile(coords: LType.Coords, done: (error?: Error, tile?: HTMLImageElement) => void) {
      const tile = document.createElement("img")
      tile.alt = ""
      tile.setAttribute("role", "presentation")
      tile.crossOrigin = "anonymous"

      let retryCount = 0
      const maxRetries = 3
      const subdomainsList: string[] = Array.isArray(this.options.subdomains)
        ? this.options.subdomains
        : typeof this.options.subdomains === "string"
        ? this.options.subdomains.split("")
        : ["0", "1", "2", "3"]

      let currentSubdomainIndex = Math.abs(coords.x + coords.y) % subdomainsList.length

      const getUrl = (subdomainIdx: number, retry: number) => {
        const s = subdomainsList[subdomainIdx % subdomainsList.length]
        const z = typeof this._getZoomForUrl === "function" ? this._getZoomForUrl() : coords.z
        let url = L.Util.template(this._url, {
          ...coords,
          x: coords.x,
          y: coords.y,
          z,
          s,
          r: this.options.detectRetina && L.Browser?.retina && this.options.maxZoom ? "@2x" : "",
        })
        if (retry > 0) {
          url += (url.includes("?") ? "&" : "?") + `_r=${retry}&_t=${Date.now()}`
        }
        return url
      }

      const getFallbackUrl = () => {
        const key = styleOption.key
        if (key === "google-hybrid") {
          return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${coords.z}/${coords.y}/${coords.x}`
        }
        if (key === "google-terrain") {
          return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${coords.z}/${coords.y}/${coords.x}`
        }
        if (key === "carto-dark") {
          return `https://a.basemaps.cartocdn.com/dark_all/${coords.z}/${coords.x}/${coords.y}.png`
        }
        return `https://a.basemaps.cartocdn.com/rastertiles/voyager/${coords.z}/${coords.x}/${coords.y}.png`
      }

      let isDone = false

      const onLoad = () => {
        if (!isDone) {
          isDone = true
          done(undefined, tile)
        }
      }

      const onError = () => {
        if (isDone) return

        if (retryCount < maxRetries) {
          retryCount++
          // Deterministic modulo failed; rotate to alternate subdomain (e.g. mt0 -> mt1 -> mt2 -> mt3)
          currentSubdomainIndex = (currentSubdomainIndex + 1) % subdomainsList.length
          const delay = retryCount * 250 // 250ms, 500ms, 750ms backoff
          setTimeout(() => {
            if (!isDone) {
              tile.src = getUrl(currentSubdomainIndex, retryCount)
            }
          }, delay)
        } else {
          // If all retries to primary tile server failed, fallback to high-availability CDN
          const fallback = getFallbackUrl()
          if (tile.src !== fallback) {
            tile.src = fallback
          } else {
            isDone = true
            done(new Error("Tile load failed after all retries and fallback"), tile)
          }
        }
      }

      tile.addEventListener("load", onLoad)
      tile.addEventListener("error", onError)

      tile.src = getUrl(currentSubdomainIndex, 0)
      return tile
    },
  })

  return new ResilientTileLayer(styleOption.tileUrl, {
    maxZoom: styleOption.maxZoom,
    subdomains: styleOption.subdomains,
    keepBuffer: 8,
    updateWhenIdle: false,
    updateWhenZooming: false,
    crossOrigin: "anonymous",
  })
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function PhotoMapView() {
  const locale = useLocale()
  const { userInfo } = useApp()
  const isAdmin = userInfo?.type === UserTypeEnum.ADMIN

  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<LType.Map | null>(null)
  const tileLayerRef = useRef<LType.TileLayer | null>(null)
  const markersLayerRef = useRef<LType.LayerGroup | null>(null)
  const markerMapRef = useRef<Map<string, LType.Marker>>(new Map())
  const hasFitBoundsInitialRef = useRef<boolean>(false)
  const layerMenuRef = useRef<HTMLDivElement>(null)
  const mobileLayerMenuRef = useRef<HTMLDivElement>(null)
  const albumMenuRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const thumbnailStripRef = useRef<HTMLDivElement>(null)
  const userMarkerRef = useRef<LType.Marker | null>(null)

  const {
    coords: userCoords,
    requestLocation: requestUserLocation,
    loading: locatingUser,
    permissionDenied,
    unblockGuide,
  } = useUserLocation()

  // First-visit & revisit location prompt notification state
  const [showLocationPrompt, setShowLocationPrompt] = useState<boolean>(false)
  const [locationGuideOpen, setLocationGuideOpen] = useState<boolean>(false)

  // Automatically request/prompt for location on entering the map if not yet granted and not dismissed in current session
  useEffect(() => {
    if (typeof window === "undefined") return
    // If user already granted location and coords are present, do not show banner
    if (userCoords) {
      setShowLocationPrompt(false)
      return
    }
    // Check if dismissed in this specific browser session across gallery or map
    const dismissedThisSession =
      sessionStorage.getItem("naypict_loc_prompt_dismissed") === "1" ||
      sessionStorage.getItem("naypict_map_loc_prompt_dismissed") === "1"

    if (!dismissedThisSession && !permissionDenied) {
      // Delay slightly for map tile initialization
      const timer = setTimeout(() => {
        setShowLocationPrompt(true)
      }, 700)
      return () => clearTimeout(timer)
    }
  }, [userCoords, permissionDenied])

  // Dismiss location prompt for the current session (will ask again on next visit/session if not allowed)
  const handleDismissLocationPrompt = () => {
    sessionStorage.setItem("naypict_loc_prompt_dismissed", "1")
    sessionStorage.setItem("naypict_map_loc_prompt_dismissed", "1")
    setShowLocationPrompt(false)
  }

  // Handle direct user tap on "Enable Location" from the prompt banner
  const handleEnableLocationFromPrompt = async () => {
    const loc = await requestUserLocation(true)
    if (loc) {
      setShowLocationPrompt(false)
      if (mapInstanceRef.current) {
        mapInstanceRef.current.flyTo([loc.latitude, loc.longitude], 15, { duration: 1.2 })
      }
      toast.success("Location enabled")
    } else {
      setLocationGuideOpen(true)
    }
  }

  const [photos, setPhotos] = useState<PhotoVo[]>([])
  const [untaggedPhotos, setUntaggedPhotos] = useState<PhotoVo[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState<number>(0)
  const [mapReady, setMapReady] = useState<boolean>(false)
  const [selectedCluster, setSelectedCluster] = useState<GeoSpot | null>(null)
  const [activePhotoIndex, setActivePhotoIndex] = useState<number>(0)

  // Custom spot cover photos dictionary (mapping spot coordinate key -> chosen photoId)
  const [spotCovers, setSpotCovers] = useState<Record<string, string>>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("naypict_spot_covers")
        if (saved) return JSON.parse(saved)
      } catch (e) {
        console.error("Failed to parse spot covers:", e)
      }
    }
    return {}
  })

  // Bottom drawer panel state (defaults to closed)
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false)
  const [drawerTab, setDrawerTab] = useState<"spots" | "map" | "untagged">("spots")

  // Map layer/style switcher state
  const [mapStyle, setMapStyle] = useState<MapStyleKey>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("naypict_map_style") as MapStyleKey
      if (saved && MAP_STYLE_OPTIONS.some((o) => o.key === saved)) return saved
    }
    return "google-streets"
  })
  const [isLayerMenuOpen, setIsLayerMenuOpen] = useState<boolean>(false)

  // Album filter state (Saran No. 2)
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>("all")
  const [isAlbumMenuOpen, setIsAlbumMenuOpen] = useState<boolean>(false)
  const [albumSearchQuery, setAlbumSearchQuery] = useState<string>("")

  // Timeline & Year filter state (Saran No. 3)
  const [selectedYear, setSelectedYear] = useState<number | "all">("all")
  const [isTimelineOpen, setIsTimelineOpen] = useState<boolean>(false)

  // Dialog states
  const [untaggedDialogOpen, setUntaggedDialogOpen] = useState<boolean>(false)
  const [allSpotsDialogOpen, setAllSpotsDialogOpen] = useState<boolean>(false)
  const [singleGeotagPhotoId, setSingleGeotagPhotoId] = useState<string | null>(null)
  const [editSpotDialogOpen, setEditSpotDialogOpen] = useState<boolean>(false)
  const [spotToEdit, setSpotToEdit] = useState<GeoSpot | null>(null)

  // Center map on user's current GPS location with mobile direct gesture optimization
  const handleLocateUser = async () => {
    // If coords are already available, center map immediately for instant feedback
    if (userCoords && mapInstanceRef.current) {
      mapInstanceRef.current.flyTo([userCoords.latitude, userCoords.longitude], 15, { duration: 1.2 })
    }

    // Actively request fresh location (direct user tap guarantees browser permission prompt pop-up)
    const loc = await requestUserLocation(true)
    if (loc) {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.flyTo([loc.latitude, loc.longitude], 15, { duration: 1.2 })
      }
      toast.success("Centered on your location")
      setShowLocationPrompt(false)
    } else {
      // If permission is denied or blocked, display step-by-step device unblock guide
      setLocationGuideOpen(true)
    }
  }

  // Render or update pulsing blue dot for live user location on Leaflet
  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map || !mapReady) return

    if (!userCoords) {
      if (userMarkerRef.current) {
        map.removeLayer(userMarkerRef.current)
        userMarkerRef.current = null
      }
      return
    }

    import("leaflet").then((LMod) => {
      const L = LMod.default || LMod
      const userLatLng: LType.LatLngTuple = [userCoords.latitude, userCoords.longitude]

      const userIcon = L.divIcon({
        className: "user-location-marker",
        html: `
          <div class="relative flex items-center justify-center size-6 pointer-events-none select-none">
            <div class="absolute size-6 rounded-full bg-sky-500/35 animate-ping"></div>
            <div class="absolute size-4 rounded-full bg-sky-500/60 animate-pulse"></div>
            <div class="size-3.5 rounded-full bg-sky-500 border-2 border-white shadow-md"></div>
          </div>
        `,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      })

      if (!userMarkerRef.current) {
        userMarkerRef.current = L.marker(userLatLng, {
          icon: userIcon,
          zIndexOffset: 1000,
          title: "Your Location",
        }).addTo(map)
      } else {
        userMarkerRef.current.setLatLng(userLatLng)
      }
    })
  }, [userCoords, mapReady])

  // Fullscreen PhotoViewer state on map
  const [viewerOpen, setViewerOpen] = useState<boolean>(false)
  const [viewerIndex, setViewerIndex] = useState<number>(0)
  const [viewerPhotos, setViewerPhotos] = useState<PhotoVo[]>([])

  const handleOpenPhotoViewer = useCallback((photoList: PhotoVo[], startIdx: number) => {
    setViewerPhotos(photoList)
    setViewerIndex(startIdx)
    setViewerOpen(true)
  }, [])

  // Close popover menus (layer menu, album menu, timeline) on outside click
  useEffect(() => {
    function handleClickOutside(e: PointerEvent | MouseEvent) {
      const target = e.target as Node
      const clickedDesktopLayer = layerMenuRef.current?.contains(target)
      const clickedMobileLayer = mobileLayerMenuRef.current?.contains(target)
      if (!clickedDesktopLayer && !clickedMobileLayer) {
        setIsLayerMenuOpen(false)
      }
      if (albumMenuRef.current && !albumMenuRef.current.contains(target)) {
        setIsAlbumMenuOpen(false)
      }
      if (timelineRef.current && !timelineRef.current.contains(target)) {
        const el = e.target as HTMLElement
        if (!el?.closest?.("[data-timeline-toggle]")) {
          setIsTimelineOpen(false)
        }
      }
    }
    if (isLayerMenuOpen || isAlbumMenuOpen || isTimelineOpen) {
      document.addEventListener("pointerdown", handleClickOutside)
    }
    return () => {
      document.removeEventListener("pointerdown", handleClickOutside)
    }
  }, [isLayerMenuOpen, isAlbumMenuOpen, isTimelineOpen])

  // Available albums derived from loaded photos with geotags (Saran No. 2)
  const availableAlbums = useMemo(() => {
    const map = new Map<string, { albumId: string; name: string; count: number; coverUrl?: string }>()
    for (const photo of photos) {
      if (photo.albums && photo.albums.length > 0) {
        for (const alb of photo.albums) {
          const existing = map.get(alb.albumId)
          if (existing) {
            existing.count++
            if (!existing.coverUrl && (photo.thumbnail || photo.preview)) {
              existing.coverUrl = photo.thumbnail || photo.preview
            }
          } else {
            map.set(alb.albumId, {
              albumId: alb.albumId,
              name: alb.name,
              count: 1,
              coverUrl: photo.thumbnail || photo.preview,
            })
          }
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count)
  }, [photos])

  const selectedAlbum = useMemo(() => {
    if (selectedAlbumId === "all") return null
    return availableAlbums.find((a) => a.albumId === selectedAlbumId) || null
  }, [availableAlbums, selectedAlbumId])

  // Available years derived from photos' takenTime or createTime (Saran No. 3)
  const availableYears = useMemo(() => {
    const yearCounts = new Map<number, number>()
    for (const p of photos) {
      const timeStr = p.takenTime || p.createTime
      if (timeStr) {
        const d = parseTime(timeStr)
        if (d && !isNaN(d.getFullYear())) {
          const yr = d.getFullYear()
          yearCounts.set(yr, (yearCounts.get(yr) || 0) + 1)
        }
      }
    }
    const years = Array.from(yearCounts.keys()).sort((a, b) => a - b)
    const descYears = [...years].reverse()
    return {
      years,
      descYears,
      counts: yearCounts,
      minYear: years.length > 0 ? years[0] : new Date().getFullYear(),
      maxYear: years.length > 0 ? years[years.length - 1] : new Date().getFullYear(),
    }
  }, [photos])

  // Filtered photos based on active Album and Year filters
  const filteredPhotos = useMemo(() => {
    return photos.filter((p) => {
      // Album filter
      if (selectedAlbumId !== "all") {
        const inAlbum = p.albums?.some((a) => a.albumId === selectedAlbumId)
        if (!inAlbum) return false
      }
      // Year filter
      if (selectedYear !== "all") {
        const timeStr = p.takenTime || p.createTime
        if (!timeStr) return false
        const d = parseTime(timeStr)
        if (!d || d.getFullYear() !== selectedYear) return false
      }
      return true
    })
  }, [photos, selectedAlbumId, selectedYear])

  // Group photos that are at the exact same physical spot, prioritizing custom cover photo
  const geoSpots = useMemo(() => {
    return groupExactGeoSpots(filteredPhotos, 0.008, spotCovers)
  }, [filteredPhotos, spotCovers])

  // Active filter state check & reset helper
  const hasActiveFilter = selectedAlbumId !== "all" || selectedYear !== "all"

  const handleResetFilters = () => {
    setSelectedAlbumId("all")
    setSelectedYear("all")
  }

  // Smoothly fit map camera bounds when active filter changes
  useEffect(() => {
    if (!mapReady || !mapInstanceRef.current || !geoSpots.length) return
    if (selectedAlbumId === "all" && selectedYear === "all") return

    import("leaflet").then((LMod) => {
      const L = LMod.default || LMod
      const bounds = L.latLngBounds(geoSpots.map((s) => [s.latitude, s.longitude] as LType.LatLngTuple))
      if (bounds.isValid()) {
        mapInstanceRef.current?.flyToBounds(bounds.pad(0.15), { duration: 1.2, maxZoom: 16 })
      }
    })
  }, [selectedAlbumId, selectedYear, geoSpots, mapReady])

  // Clear selected cluster if it is filtered out
  useEffect(() => {
    if (selectedCluster && !geoSpots.some((s) => s.id === selectedCluster.id)) {
      setSelectedCluster(null)
    }
  }, [geoSpots, selectedCluster])

  // Preload thumbnails of all photos in the selected cluster into memory cache for 0ms transitions
  useEffect(() => {
    if (!selectedCluster || typeof window === "undefined") return
    selectedCluster.photos.forEach((p) => {
      const url = p.thumbnail || p.preview
      if (url) {
        const img = new window.Image()
        img.src = url
      }
    })
  }, [selectedCluster])

  // Fetch all geotagged photos on mount or retry
  useEffect(() => {
    let isMounted = true
    setLoading(true)
    setLoadError(null)
    photoMapList()
      .then((data) => {
        if (isMounted) {
          const validCoords = (data ?? []).filter(
            (p) =>
              typeof p.latitude === "number" &&
              typeof p.longitude === "number" &&
              !isNaN(p.latitude) &&
              !isNaN(p.longitude)
          )
          setPhotos(validCoords)
        }
      })
      .catch((err) => {
        console.error("Failed to load map photos:", err)
        if (isMounted) {
          setLoadError("Unable to load map locations.")
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false)
      })

    return () => {
      isMounted = false
    }
  }, [reloadNonce])

  // Fetch untagged photos for Admin to manage missing GPS coordinates
  useEffect(() => {
    if (!isAdmin) return
    let isMounted = true
    photoUntaggedList()
      .then((data) => {
        if (isMounted) {
          setUntaggedPhotos(data ?? [])
        }
      })
      .catch((err) => {
        console.error("Failed to load untagged photos:", err)
      })

    return () => {
      isMounted = false
    }
  }, [isAdmin])

  // Active map style definition
  const currentMapStyleOption = useMemo(() => {
    return MAP_STYLE_OPTIONS.find((s) => s.key === mapStyle) || MAP_STYLE_OPTIONS[0]
  }, [mapStyle])

  const styleRef = useRef(currentMapStyleOption)
  useEffect(() => {
    styleRef.current = currentMapStyleOption
  }, [currentMapStyleOption])

  // Initialize Leaflet map once on container mount
  useEffect(() => {
    if (typeof window === "undefined" || !mapContainerRef.current) return

    let isDisposed = false

    async function initMap() {
      const L = (await import("leaflet")).default

      if (isDisposed || !mapContainerRef.current) return

      // Clean up previous instance if any
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove()
        mapInstanceRef.current = null
      }

      const defaultCenter: [number, number] = [-2.5, 118.0] // Center of Indonesia / World view
      const defaultZoom = 5

      const map = L.map(mapContainerRef.current, {
        center: defaultCenter,
        zoom: defaultZoom,
        zoomControl: false,
        attributionControl: false,
      })

      // Add custom zoom control in bottom right
      L.control.zoom({ position: "bottomright" }).addTo(map)

      const initialStyle = styleRef.current
      const tileLayer = createResilientTileLayer(L, initialStyle).addTo(map)
      tileLayerRef.current = tileLayer

      const markersLayer = L.layerGroup().addTo(map)
      markersLayerRef.current = markersLayer
      mapInstanceRef.current = map

      if (!isDisposed) {
        setMapReady(true)
      }
    }

    initMap()

    return () => {
      isDisposed = true
      setMapReady(false)
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove()
        mapInstanceRef.current = null
      }
    }
  }, [])

  // Switch tile layer smoothly when mapStyle changes
  useEffect(() => {
    if (!mapInstanceRef.current || !mapReady) return

    let isDisposed = false

    async function switchTileLayer() {
      const L = (await import("leaflet")).default
      if (isDisposed || !mapInstanceRef.current) return

      if (tileLayerRef.current) {
        mapInstanceRef.current.removeLayer(tileLayerRef.current)
      }

      const newTileLayer = createResilientTileLayer(L, currentMapStyleOption).addTo(mapInstanceRef.current)

      // Ensure tile layer stays beneath the markers
      newTileLayer.bringToBack()
      tileLayerRef.current = newTileLayer
    }

    switchTileLayer()

    return () => {
      isDisposed = true
    }
  }, [mapStyle, currentMapStyleOption.tileUrl, currentMapStyleOption.maxZoom, currentMapStyleOption.subdomains, mapReady])

  // Handle map style change & save to localStorage
  const handleSelectMapStyle = (key: MapStyleKey) => {
    setMapStyle(key)
    setIsLayerMenuOpen(false)
    if (typeof window !== "undefined") {
      localStorage.setItem("naypict_map_style", key)
    }
  }

  // Handle container resize when sidebar toggles or viewport changes
  useEffect(() => {
    if (!mapReady || !mapContainerRef.current) return
    const ro = new ResizeObserver(() => {
      mapInstanceRef.current?.invalidateSize()
    })
    ro.observe(mapContainerRef.current)
    return () => {
      ro.disconnect()
    }
  }, [mapReady])

  // Set custom pin cover photo for a spot
  const handleSetSpotCover = useCallback(
    (spot: GeoSpot, photo: PhotoVo) => {
      const key = `${spot.latitude.toFixed(5)}_${spot.longitude.toFixed(5)}`
      setSpotCovers((prev) => {
        const next = { ...prev, [key]: photo.photoId, [spot.id]: photo.photoId }
        if (typeof window !== "undefined") {
          localStorage.setItem("naypict_spot_covers", JSON.stringify(next))
        }
        return next
      })

      // Also update selectedCluster in-place so chosen photo moves to index 0
      setSelectedCluster((prev) => {
        if (!prev || prev.id !== spot.id) return prev
        const photosCopy = [...prev.photos]
        const targetIdx = photosCopy.findIndex((p) => p.photoId === photo.photoId)
        if (targetIdx > 0) {
          const [chosen] = photosCopy.splice(targetIdx, 1)
          photosCopy.unshift(chosen)
        }
        return {
          ...prev,
          photos: photosCopy,
        }
      })
      setActivePhotoIndex(0)

      toast.success(`"${photo.name}" set as map cover`)
    },
    []
  )

  // Smart Thumbnail Memory Buffer: Pre-cache adjacent spot photos for instant 0ms switching
  useEffect(() => {
    if (!selectedCluster || !selectedCluster.photos.length) return
    const photos = selectedCluster.photos
    const indicesToPreload = [activePhotoIndex - 1, activePhotoIndex + 1].filter(
      (idx) => idx >= 0 && idx < photos.length
    )
    indicesToPreload.forEach((idx) => {
      const p = photos[idx]
      const src = p?.thumbnail || p?.preview
      if (src && typeof window !== "undefined") {
        const img = new Image()
        img.src = src
      }
    })
  }, [selectedCluster, activePhotoIndex])

  // Dynamically render screen-level clusters whenever map is panned, zoomed, or spots update
  const renderMarkers = useCallback(async () => {
    if (!mapReady || !mapInstanceRef.current || !markersLayerRef.current) return

    const L = (await import("leaflet")).default
    const map = mapInstanceRef.current
    if (!map || !markersLayerRef.current) return

    markersLayerRef.current.clearLayers()
    markerMapRef.current.clear()

    const screenClusters = computeScreenClusters(geoSpots, map, 44)

    screenClusters.forEach((cluster) => {
      const topPhoto = cluster.photos[0]
      if (!topPhoto) return

      const rawImgUrl = topPhoto.thumbnail || topPhoto.preview || ""
      const imgUrl = rawImgUrl ? encodeURI(rawImgUrl).replace(/"/g, '&quot;').replace(/'/g, '&#39;') : ""
      const isSelected = selectedCluster?.id === cluster.id
      const count = cluster.photos.length
      const isMulti = count > 1
      const isTopVideo = Boolean(
        topPhoto.type?.startsWith("video/") ||
        topPhoto.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
      )

      const secondPhoto = cluster.photos[1]
      const secondRaw = secondPhoto?.thumbnail || secondPhoto?.preview || ""
      const secondImgUrl = secondRaw ? encodeURI(secondRaw).replace(/"/g, '&quot;').replace(/'/g, '&#39;') : ""

      const thirdPhoto = cluster.photos[2]
      const thirdRaw = thirdPhoto?.thumbnail || thirdPhoto?.preview || ""
      const thirdImgUrl = thirdRaw ? encodeURI(thirdRaw).replace(/"/g, '&quot;').replace(/'/g, '&#39;') : ""

      // Custom HTML pin marker with ultra-high-contrast dual contour, luminescent ambient halo, ground anchor shadow, and calibrated pointer
      const customIcon = L.divIcon({
        className: "photo-marker-icon",
        html: `
          <div class="group relative cursor-pointer transition-all duration-200 transform hover:scale-110 select-none ${
            isSelected ? "scale-115 z-50 pin-deck-fanned" : ""
          }">
            <!-- High-Contrast Ground Anchor Shadow on Map Surface -->
            <div class="absolute -bottom-2 left-1/2 -translate-x-1/2 w-6 h-2 bg-black/85 rounded-full blur-[1.5px] pointer-events-none"></div>

            <!-- Luminescent Ambient Halo & Dual Concentric Sonar Waves -->
            <div class="pin-contrast-halo ${isSelected ? "pin-contrast-halo-selected" : ""}"></div>
            ${
              isSelected || count > 2
                ? `
              <div class="radar-pin-halo"></div>
              <div class="radar-pin-halo radar-pin-halo-delay"></div>
            `
                : ""
            }

            ${
              isMulti
                ? `
              <!-- 3D Photo Deck Fan-out Underlays with real thumbnail previews -->
              <div class="absolute inset-0 rounded-2xl bg-neutral-900 border-2 border-emerald-500/90 shadow-md shadow-black/80 ring-1 ring-black/90 pointer-events-none pin-deck-underlay-right overflow-hidden">
                ${
                  secondImgUrl
                    ? `<img src="${secondImgUrl}" alt="" class="w-full h-full object-cover opacity-85" loading="lazy" decoding="async" />`
                    : `<div class="w-full h-full bg-neutral-800"></div>`
                }
              </div>
              <div class="absolute inset-0 rounded-2xl bg-neutral-900 border-2 border-emerald-400/90 shadow-md shadow-black/80 ring-1 ring-black/90 pointer-events-none pin-deck-underlay-left overflow-hidden">
                ${
                  thirdImgUrl
                    ? `<img src="${thirdImgUrl}" alt="" class="w-full h-full object-cover opacity-75" loading="lazy" decoding="async" />`
                    : `<div class="w-full h-full bg-neutral-800"></div>`
                }
              </div>
            `
                : ""
            }

            <!-- Main Photo Frame with high-contrast dual contour (Outer Black Ring + Crisp White/Emerald Stroke + Emerald Ambient Glow) -->
            <div class="relative w-10.5 h-10.5 rounded-2xl overflow-hidden shadow-[0_4px_16px_rgba(0,0,0,0.85)] ${
              isSelected
                ? "border-[2.5px] border-emerald-300 ring-2 ring-emerald-400 ring-offset-2 ring-offset-neutral-950 shadow-emerald-500/55"
                : "border-[2.5px] border-white ring-2 ring-black/95 shadow-[0_0_13px_rgba(16,185,129,0.7),0_4px_14px_rgba(0,0,0,0.9)]"
            } bg-neutral-900">
              ${
                imgUrl
                  ? `<img src="${imgUrl}" alt="" data-map-fallback="1" style="position: absolute !important; top: 0 !important; left: 0 !important; width: 100% !important; height: 100% !important; min-width: 100% !important; min-height: 100% !important; max-width: none !important; max-height: none !important; object-fit: cover !important; object-position: center center !important; display: block !important;" loading="lazy" decoding="async" />`
                  : `<div class="w-full h-full bg-emerald-600 flex items-center justify-center text-white text-xs font-bold">📷</div>`
              }
              ${
                isTopVideo
                  ? `<div style="position: absolute; bottom: 2px; right: 2px; width: 13px; height: 13px; border-radius: 4px; background: rgba(0,0,0,0.85); display: flex; align-items: center; justify-content: center; color: white; border: 1px solid rgba(255,255,255,0.3); z-index: 5; pointer-events: none;">
                      <svg style="width: 7px; height: 7px; fill: currentColor; margin-left: 1px;" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    </div>`
                  : ""
              }
            </div>

            <!-- Calibrated bottom anchor pointer tip with dual-contour contrast -->
            <div class="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 ${
              isSelected
                ? "bg-emerald-300 border-r-[2.5px] border-b-[2.5px] border-emerald-300 ring-1 ring-black/90"
                : "bg-white border-r-[2.5px] border-b-[2.5px] border-white ring-1 ring-black/90"
            } shadow-[0_2px_4px_rgba(0,0,0,0.9)] pointer-events-none"></div>

            ${
              isMulti
                ? `
              <!-- High-Contrast Count Badge on Top Right -->
              <div class="absolute -top-2 -right-2 px-1.5 py-0.5 min-w-5 h-5 rounded-full ${
                cluster.isMultiLocation ? "bg-sky-500 ring-2 ring-black/90" : "bg-emerald-500 ring-2 ring-black/90"
              } text-white font-black text-[11px] leading-none flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.9)] border-2 border-white pointer-events-none">
                ${count}
              </div>
            `
                : ""
            }
          </div>
        `,
        iconSize: [42, 50],
        iconAnchor: [21, 48],
        popupAnchor: [0, -46],
      })

      const marker = L.marker([cluster.latitude, cluster.longitude], { icon: customIcon })

      // Magnetic Micro-Card Float on Hover (Instant Preview Popover)
      const photoDate = topPhoto.takenTime ? formatRelativeTime(topPhoto.takenTime, locale) : ""
      const photoName = topPhoto.name || "Photo"
      const photoTitle = photoName.lastIndexOf('.') > 0 ? photoName.slice(0, photoName.lastIndexOf('.')) : photoName
      const safePhotoTitle = escapeHtml(photoTitle)
      const safePhotoDate = photoDate ? escapeHtml(photoDate) : ""

      marker.bindTooltip(
        `
        <div class="map-hover-card-content text-white text-left select-none pointer-events-none">
          <div class="relative w-full h-24 rounded-lg overflow-hidden bg-neutral-900 mb-1.5 border border-white/10 shadow-inner">
            ${
              imgUrl
                ? `<img src="${imgUrl}" alt="${safePhotoTitle}" data-map-fallback="1" style="width: 100%; height: 100%; object-fit: cover; display: block;" loading="lazy" />`
                : `<div class="w-full h-full flex items-center justify-center text-xs">📷</div>`
            }
            ${
              count > 1
                ? `<div class="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-full bg-black/70 backdrop-blur-md text-[10px] font-bold text-white border border-white/20">✨ ${count} Photos</div>`
                : ""
            }
            ${
              isTopVideo
                ? `<div class="absolute top-1 left-1 px-1.5 py-0.5 rounded-full bg-black/80 backdrop-blur-md text-[9px] font-bold text-white border border-white/20 flex items-center gap-1">
                    <svg class="w-2.5 h-2.5 fill-current text-emerald-400" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>Video</span>
                  </div>`
                : ""
            }
          </div>
          <div class="text-xs font-bold truncate text-white leading-tight">${safePhotoTitle}</div>
          ${safePhotoDate ? `<div class="text-[10px] text-white/60 mt-0.5">${safePhotoDate}</div>` : ""}
        </div>
      `,
        {
          className: "map-hover-card-tooltip",
          direction: "top",
          offset: [0, -48],
          opacity: 1,
        }
      )

      const attachMediaFallback = (rootEl: HTMLElement | null | undefined) => {
        const img = rootEl?.querySelector('img[data-map-fallback]') as HTMLImageElement | null
        if (!img || img.dataset.fallbackBound === '1') return
        img.dataset.fallbackBound = '1'
        img.addEventListener('error', () => {
          if (img.src && !img.src.includes('/media/')) {
            img.src = img.src.replace(/^https?:\/\/[^/]+/, '/media')
          }
        })
      }

      marker.on("add", () => {
        attachMediaFallback(marker.getElement())
      })
      marker.on("tooltipopen", (ev: any) => {
        attachMediaFallback(ev?.tooltip?.getElement?.())
      })

      // Marker click:
      // If multi-location cluster at lower zoom -> cinematic fly-to zoom in and separate pins!
      // If single spot or max zoom -> select spot and cinematic fly-to camera glide!
      marker.on("click", (e: any) => {
        if (e && e.originalEvent) {
          L.DomEvent.stopPropagation(e)
        }
        if (cluster.isMultiLocation && map.getZoom() < 18) {
          const bounds = L.latLngBounds(cluster.spots.map((s) => [s.latitude, s.longitude]))
          map.flyToBounds(bounds, { padding: [80, 80], maxZoom: 18, duration: 1.4, easeLinearity: 0.25 })
        } else {
          const spotToSelect = cluster.spots[0]
          if (typeof window !== "undefined" && window.innerWidth < 640) {
            setIsSidebarOpen(false)
          }
          setSelectedCluster(spotToSelect)
          setActivePhotoIndex(0)
          map.flyTo([spotToSelect.latitude, spotToSelect.longitude], Math.max(map.getZoom(), 16), {
            duration: 1.4,
            easeLinearity: 0.25,
          })
        }
      })

      markersLayerRef.current?.addLayer(marker)
      markerMapRef.current.set(cluster.id, marker)
    })

    // Automatically fit map bounds to show all markers on initial load
    if (!hasFitBoundsInitialRef.current && geoSpots.length > 0 && mapInstanceRef.current) {
      const bounds = L.latLngBounds(geoSpots.map((c) => [c.latitude, c.longitude]))
      mapInstanceRef.current.fitBounds(bounds, { padding: [60, 60], maxZoom: 14 })
      hasFitBoundsInitialRef.current = true
    }
  }, [mapReady, geoSpots, selectedCluster?.id, locale])

  // Re-calculate screen clusters on map zoom/pan/ready/spots change
  useEffect(() => {
    if (!mapReady || !mapInstanceRef.current) return
    const map = mapInstanceRef.current

    renderMarkers()

    map.on("zoomend", renderMarkers)
    map.on("moveend", renderMarkers)

    // Close preview card when clicking empty map canvas
    const handleMapClick = () => {
      setSelectedCluster(null)
    }
    map.on("click", handleMapClick)

    return () => {
      map.off("zoomend", renderMarkers)
      map.off("moveend", renderMarkers)
      map.off("click", handleMapClick)
    }
  }, [mapReady, renderMarkers])

  // Center map on a specific photo from bottom carousel with Cinematic Fly-To Glide
  const handleFlyToPhoto = useCallback(
    (photo: PhotoVo) => {
      if (typeof photo.latitude !== "number" || typeof photo.longitude !== "number") return

      // Find the exact geo spot this photo belongs to
      const matchedSpot = geoSpots.find((s) =>
        s.photos.some((p) => p.photoId === photo.photoId)
      )

      if (matchedSpot) {
        setSelectedCluster(matchedSpot)
        const photoIdx = matchedSpot.photos.findIndex((p) => p.photoId === photo.photoId)
        setActivePhotoIndex(photoIdx >= 0 ? photoIdx : 0)
        mapInstanceRef.current?.flyTo([matchedSpot.latitude, matchedSpot.longitude], 17, {
          duration: 1.4,
          easeLinearity: 0.25,
        })
      }
    },
    [geoSpots]
  )

  // Fit bounds to all photos
  const handleFitAll = useCallback(async () => {
    if (!mapInstanceRef.current || geoSpots.length === 0) return
    const L = (await import("leaflet")).default
    const bounds = L.latLngBounds(geoSpots.map((c) => [c.latitude, c.longitude]))
    mapInstanceRef.current.fitBounds(bounds, { padding: [60, 60], maxZoom: 15 })
  }, [geoSpots])

  // Callback when untagged photos are successfully geotagged
  const handleGeotagSuccess = useCallback(
    (geotaggedIds: string[], changes: Partial<PhotoVo>) => {
      // 1. Find the geotagged photo objects from untagged state
      const newlyGeotagged = untaggedPhotos.filter((p) => geotaggedIds.includes(p.photoId))

      // 2. Remove them from untaggedPhotos
      setUntaggedPhotos((prev) => prev.filter((p) => !geotaggedIds.includes(p.photoId)))

      // 3. Add to mapped photos if valid coordinates
      if (
        typeof changes.latitude === "number" &&
        typeof changes.longitude === "number" &&
        !isNaN(changes.latitude) &&
        !isNaN(changes.longitude) &&
        changes.latitude >= -90 &&
        changes.latitude <= 90 &&
        changes.longitude >= -180 &&
        changes.longitude <= 180
      ) {
        const updatedMapped: PhotoVo[] = newlyGeotagged.map((p) => ({
          ...p,
          ...changes,
        }))

        setPhotos((prev) => [...prev, ...updatedMapped])

        // Fly camera to the new coordinate
        mapInstanceRef.current?.flyTo([changes.latitude, changes.longitude], 16, {
          duration: 1.2,
        })
      }
    },
    [untaggedPhotos]
  )

  // Get active photo from selected spot
  const currentPhoto = selectedCluster
    ? selectedCluster.photos[activePhotoIndex] || selectedCluster.photos[0]
    : null

  // Determine if active media in selected spot preview is a video
  const isCurrentVideo = Boolean(
    currentPhoto?.type?.startsWith("video/") ||
    currentPhoto?.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
  )

  // Parse video duration from exif metadata if present
  const currentVideoDuration = useMemo(() => {
    if (!isCurrentVideo || !currentPhoto?.exif) return null
    try {
      const parsed = typeof currentPhoto.exif === "string" ? JSON.parse(currentPhoto.exif) : currentPhoto.exif
      return parsed?.Duration || null
    } catch {
      return null
    }
  }, [isCurrentVideo, currentPhoto?.exif])

  // Next / Prev handlers for clustered photo browsing
  const handleNextPhoto = useCallback(() => {
    if (!selectedCluster || selectedCluster.photos.length <= 1) return
    setActivePhotoIndex((prev) => (prev + 1) % selectedCluster.photos.length)
  }, [selectedCluster])

  const handlePrevPhoto = useCallback(() => {
    if (!selectedCluster || selectedCluster.photos.length <= 1) return
    setActivePhotoIndex((prev) =>
      prev === 0 ? selectedCluster.photos.length - 1 : prev - 1
    )
  }, [selectedCluster])

  // Auto-scroll ONLY the thumbnail strip container to keep the active photo centered and visible
  useEffect(() => {
    if (!thumbnailStripRef.current) return
    const container = thumbnailStripRef.current
    const activeBtn = container.children[activePhotoIndex] as HTMLElement | undefined
    if (activeBtn) {
      const targetScrollLeft = activeBtn.offsetLeft - (container.clientWidth - activeBtn.clientWidth) / 2
      container.scrollTo({
        left: Math.max(0, targetScrollLeft),
        behavior: "smooth",
      })
    }
    // Prevent ancestor scrolling: ensure the floating spot card is never scrolled horizontally
    if (spotCardRef.current && spotCardRef.current.scrollLeft !== 0) {
      spotCardRef.current.scrollLeft = 0
    }
  }, [activePhotoIndex, selectedCluster])

  // Prevent any horizontal scroll displacement on the floating preview card
  useEffect(() => {
    const el = spotCardRef.current
    if (!el) return
    const resetScroll = () => {
      if (el.scrollLeft !== 0) {
        el.scrollLeft = 0
      }
    }
    el.addEventListener("scroll", resetScroll, { passive: true })
    resetScroll()
    return () => el.removeEventListener("scroll", resetScroll)
  }, [selectedCluster, activePhotoIndex])

  // Support keyboard navigation (ArrowLeft / ArrowRight / Escape) when spot card is selected
  useEffect(() => {
    if (!selectedCluster || viewerOpen || editSpotDialogOpen || untaggedDialogOpen || allSpotsDialogOpen) return

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowRight") {
        e.preventDefault()
        handleNextPhoto()
      } else if (e.key === "ArrowLeft") {
        e.preventDefault()
        handlePrevPhoto()
      } else if (e.key === "Escape") {
        e.preventDefault()
        setSelectedCluster(null)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [selectedCluster, viewerOpen, editSpotDialogOpen, untaggedDialogOpen, allSpotsDialogOpen, handleNextPhoto, handlePrevPhoto])

  // Ref to the floating spot preview card for outside click dismissal
  const spotCardRef = useRef<HTMLDivElement>(null)

  const editSpotDialogOpenRef = useRef(editSpotDialogOpen)
  editSpotDialogOpenRef.current = editSpotDialogOpen
  const allSpotsDialogOpenRef = useRef(allSpotsDialogOpen)
  allSpotsDialogOpenRef.current = allSpotsDialogOpen
  const untaggedDialogOpenRef = useRef(untaggedDialogOpen)
  untaggedDialogOpenRef.current = untaggedDialogOpen
  const viewerOpenRef = useRef(viewerOpen)
  viewerOpenRef.current = viewerOpen

  // Close floating spot card when tapping or clicking outside
  useEffect(() => {
    if (!selectedCluster) return

    function handleOutsidePointerDown(e: MouseEvent | TouchEvent) {
      // If a modal dialog or viewer is open, do not dismiss selectedCluster
      if (
        editSpotDialogOpenRef.current ||
        allSpotsDialogOpenRef.current ||
        untaggedDialogOpenRef.current ||
        viewerOpenRef.current
      ) {
        return
      }

      const target = e.target as HTMLElement | null
      if (!target) return

      // Do not dismiss if clicking inside the spot card itself
      if (spotCardRef.current && spotCardRef.current.contains(target)) {
        return
      }

      // Do not dismiss if clicking a marker icon, control button, or modal dialog
      if (
        target.closest(".leaflet-marker-icon") ||
        target.closest(".map-spot-marker") ||
        target.closest(".leaflet-control") ||
        target.closest("[data-slot='dialog-content']") ||
        target.closest("[data-slot='dialog-overlay']") ||
        target.closest("[data-slot='alert-dialog-content']") ||
        target.closest("[role='dialog']")
      ) {
        return
      }

      setSelectedCluster(null)
    }

    const timer = setTimeout(() => {
      document.addEventListener("pointerdown", handleOutsidePointerDown, true)
    }, 60)

    return () => {
      clearTimeout(timer)
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true)
    }
  }, [selectedCluster])

  // Support mobile back gesture to close spot preview card without interfering with sub-dialogs
  useEffect(() => {
    if (!selectedCluster) return

    let isPushed = false
    if (typeof window !== "undefined") {
      const stateObj = { ...window.history.state, __spot_card_active: true }
      window.history.pushState(stateObj, "", window.location.href)
      isPushed = true
    }

    const handlePopState = () => {
      // If a sub-dialog or viewer is open, let it handle its own back pop
      if (
        editSpotDialogOpenRef.current ||
        allSpotsDialogOpenRef.current ||
        untaggedDialogOpenRef.current ||
        viewerOpenRef.current
      ) {
        return
      }

      if (isPushed) {
        isPushed = false
        setSelectedCluster(null)
      }
    }

    window.addEventListener("popstate", handlePopState)

    return () => {
      window.removeEventListener("popstate", handlePopState)
      if (
        isPushed &&
        !editSpotDialogOpenRef.current &&
        !allSpotsDialogOpenRef.current &&
        !untaggedDialogOpenRef.current &&
        !viewerOpenRef.current
      ) {
        isPushed = false
        if (window.history.state?.__spot_card_active) {
          window.history.back()
        }
      }
    }
  }, [Boolean(selectedCluster)])

  // Swipe gesture handling for main spot photo
  const swipeStartXRef = useRef<number | null>(null)
  const swipeStartYRef = useRef<number | null>(null)
  const isHorizontalSwipeRef = useRef<boolean>(false)
  const isDraggingRef = useRef<boolean>(false)
  const [swipeOffset, setSwipeOffset] = useState<number>(0)
  const [isSwiping, setIsSwiping] = useState<boolean>(false)

  const handlePhotoPointerDown = (e: React.PointerEvent) => {
    if (!selectedCluster || selectedCluster.photos.length <= 1) return
    if (e.button !== 0) return
    swipeStartXRef.current = e.clientX
    swipeStartYRef.current = e.clientY
    isDraggingRef.current = true
    isHorizontalSwipeRef.current = false
    setIsSwiping(true)
  }

  const handlePhotoPointerMove = (e: React.PointerEvent) => {
    if (!isDraggingRef.current || swipeStartXRef.current === null || swipeStartYRef.current === null) return
    const diffX = e.clientX - swipeStartXRef.current
    const diffY = e.clientY - swipeStartYRef.current

    if (!isHorizontalSwipeRef.current) {
      if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 6) {
        isHorizontalSwipeRef.current = true
      }
    }

    if (isHorizontalSwipeRef.current) {
      setSwipeOffset(diffX)
    }
  }

  const handlePhotoPointerUp = (e: React.PointerEvent) => {
    if (!isDraggingRef.current || swipeStartXRef.current === null) return

    const diffX = e.clientX - swipeStartXRef.current
    const minSwipeThreshold = 35

    if (isHorizontalSwipeRef.current && Math.abs(diffX) >= minSwipeThreshold) {
      if (diffX < 0) {
        handleNextPhoto()
      } else {
        handlePrevPhoto()
      }
    }

    setSwipeOffset(0)
    setIsSwiping(false)
    isDraggingRef.current = false
    swipeStartXRef.current = null
    swipeStartYRef.current = null

    setTimeout(() => {
      isHorizontalSwipeRef.current = false
    }, 50)
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-background">
      {/* Fullscreen Map Canvas */}
      <div ref={mapContainerRef} className="w-full h-full z-0" />

      {/* Top Floating Controls Container */}
      <div className="absolute top-3 left-3 right-3 sm:right-auto z-20 pointer-events-none flex flex-col gap-2 max-w-full sm:max-w-[calc(100vw-6rem)]">
        {/* Top Buttons Bar (Wrapped naturally - No Horizontal Scrolling) */}
        <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
          {/* Title & Stats Pill */}
          <div className="flex items-center gap-2 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-2xl backdrop-blur-xl bg-background/85 dark:bg-neutral-900/85 border border-border/70 shadow-xl shrink-0">
            <MapPin className="size-3.5 sm:size-4 text-emerald-500 animate-pulse shrink-0" />
            <span className="font-bold text-xs sm:text-sm whitespace-nowrap">Photo Map</span>
            <span className="text-[10px] sm:text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 whitespace-nowrap">
              {filteredPhotos.length}{hasActiveFilter ? `/${photos.length}` : ""} media • {geoSpots.length} spots
            </span>
          </div>

          {/* Album Filter Dropdown (Saran No. 2) */}
          <div ref={albumMenuRef} className="relative shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setIsAlbumMenuOpen((prev) => !prev)
                setIsLayerMenuOpen(false)
                setIsTimelineOpen(false)
              }}
              className={`h-9 px-3 text-xs rounded-2xl backdrop-blur-xl border shadow-xl gap-1.5 cursor-pointer transition-all hover:scale-105 shrink-0 ${
                selectedAlbumId !== "all"
                  ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-600 dark:text-emerald-400 font-bold ring-1 ring-emerald-500/30"
                  : isAlbumMenuOpen
                  ? "bg-primary/20 border-primary text-primary"
                  : "bg-background/80 dark:bg-neutral-900/80 border-border/70"
              }`}
              title="Filter map media by album"
            >
              <FolderArchive className="size-3.5 text-emerald-500 shrink-0" />
              <span className="max-w-24 sm:max-w-36 truncate font-semibold">
                {selectedAlbum ? selectedAlbum.name : "Albums"}
              </span>
              {selectedAlbumId !== "all" ? (
                <span
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedAlbumId("all")
                  }}
                  className="size-4 rounded-full bg-emerald-500/30 hover:bg-emerald-500/50 flex items-center justify-center ml-0.5 cursor-pointer text-emerald-700 dark:text-emerald-300"
                  title="Clear album filter"
                >
                  <X className="size-2.5" />
                </span>
              ) : availableAlbums.length > 0 ? (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-muted text-muted-foreground font-mono">
                  {availableAlbums.length}
                </span>
              ) : null}
            </Button>

            {/* Album Popover Card (Mobile-Optimized to prevent clipping, desktop attached) */}
            {isAlbumMenuOpen && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="fixed inset-x-3 top-28 sm:absolute sm:inset-x-auto sm:top-11 sm:left-0 z-50 w-auto sm:w-80 p-2.5 rounded-3xl backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-border/80 shadow-2xl animate-in fade-in zoom-in-95 duration-150 space-y-2 max-h-[65vh] sm:max-h-96 flex flex-col"
              >
                <div className="px-2 py-1 flex items-center justify-between border-b border-border/50 pb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <FolderArchive className="size-3.5 text-emerald-500" />
                    <span>Filter by Album</span>
                  </span>
                  <span className="text-[10px] text-muted-foreground font-medium">
                    {availableAlbums.length} albums with GPS
                  </span>
                </div>

                {availableAlbums.length > 3 && (
                  <div className="relative px-1">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                    <Input
                      type="text"
                      placeholder="Search album name..."
                      value={albumSearchQuery}
                      onChange={(e) => setAlbumSearchQuery(e.target.value)}
                      className="h-8 pl-8 pr-2 text-xs rounded-xl bg-muted/50 border-border/60"
                    />
                  </div>
                )}

                <div className="space-y-1 overflow-y-auto max-h-60 scrollbar-thin scrollbar-thumb-muted pr-1">
                  {/* All Albums Option */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAlbumId("all")
                      setIsAlbumMenuOpen(false)
                    }}
                    className={`w-full flex items-center justify-between p-2 rounded-2xl transition-all text-left cursor-pointer border ${
                      selectedAlbumId === "all"
                        ? "bg-emerald-500/15 border-emerald-500/40 text-foreground ring-1 ring-emerald-500/30"
                        : "border-transparent hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="size-7 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
                        <FolderArchive className="size-3.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-xs leading-tight truncate">All Albums</p>
                        <p className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5">
                          Show all geotagged photos ({photos.length})
                        </p>
                      </div>
                    </div>
                    {selectedAlbumId === "all" && (
                      <div className="size-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 ml-1 shadow-xs">
                        <Check className="size-3 stroke-[3]" />
                      </div>
                    )}
                  </button>

                  {availableAlbums
                    .filter((alb) =>
                      !albumSearchQuery.trim() ||
                      alb.name.toLowerCase().includes(albumSearchQuery.toLowerCase().trim())
                    )
                    .map((alb) => {
                      const isActive = selectedAlbumId === alb.albumId
                      return (
                        <button
                          key={alb.albumId}
                          type="button"
                          onClick={() => {
                            setSelectedAlbumId(alb.albumId)
                            setIsAlbumMenuOpen(false)
                          }}
                          className={`w-full flex items-center justify-between p-2 rounded-2xl transition-all text-left cursor-pointer border ${
                            isActive
                              ? "bg-emerald-500/15 border-emerald-500/40 text-foreground ring-1 ring-emerald-500/30"
                              : "border-transparent hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {alb.coverUrl ? (
                              <img
                                src={alb.coverUrl}
                                alt=""
                                className="size-7 rounded-xl object-cover shrink-0 border border-border/60"
                                loading="lazy"
                                decoding="async"
                              />
                            ) : (
                              <div className="size-7 rounded-xl bg-muted flex items-center justify-center shrink-0 text-muted-foreground">
                                <FolderArchive className="size-3.5" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="font-bold text-xs leading-tight truncate">{alb.name}</p>
                              <p className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5">
                                {alb.count} photos on map
                              </p>
                            </div>
                          </div>
                          {isActive && (
                            <div className="size-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 ml-1 shadow-xs">
                              <Check className="size-3 stroke-[3]" />
                            </div>
                          )}
                        </button>
                      )
                    })}
                </div>
              </div>
            )}
          </div>

          {/* Timeline / Year Scrubber Toggle Button (Saran No. 3) */}
          <Button
            type="button"
            data-timeline-toggle
            variant="outline"
            size="sm"
            onClick={() => {
              setIsTimelineOpen((prev) => !prev)
              setIsLayerMenuOpen(false)
              setIsAlbumMenuOpen(false)
            }}
            className={`h-9 px-3 text-xs rounded-2xl backdrop-blur-xl border shadow-xl gap-1.5 cursor-pointer transition-all hover:scale-105 shrink-0 ${
              selectedYear !== "all"
                ? "bg-primary/20 border-primary text-primary font-bold ring-1 ring-primary/30"
                : isTimelineOpen
                ? "bg-primary/15 border-primary/50 text-primary"
                : "bg-background/80 dark:bg-neutral-900/80 border-border/70"
            }`}
            title="Filter map photos by year timeline"
          >
            <Calendar className="size-3.5 text-primary shrink-0" />
            <span className="font-semibold whitespace-nowrap">
              {selectedYear === "all" ? "Timeline" : selectedYear}
            </span>
            {selectedYear !== "all" && (
              <span
                onClick={(e) => {
                  e.stopPropagation()
                  setSelectedYear("all")
                }}
                className="size-4 rounded-full bg-primary/20 hover:bg-primary/40 flex items-center justify-center ml-0.5 cursor-pointer text-primary"
                title="Clear timeline year filter"
              >
                <X className="size-2.5" />
              </span>
            )}
          </Button>

          {/* Admin Manage All Spots Button */}
          {isAdmin && geoSpots.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAllSpotsDialogOpen(true)}
              className="h-9 px-3 text-xs rounded-2xl backdrop-blur-xl bg-background/80 dark:bg-neutral-900/80 border-border/70 shadow-xl gap-1.5 cursor-pointer hover:scale-105 transition-all text-emerald-600 dark:text-emerald-400 font-semibold shrink-0"
              title="Open and manage all media map spots"
            >
              <ListFilter className="size-3.5 text-emerald-500 shrink-0" />
              <span className="whitespace-nowrap">Manage Spots ({geoSpots.length})</span>
            </Button>
          )}

          {/* Fit All Photos Button */}
          {photos.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleFitAll}
              className="h-9 px-3 text-xs rounded-2xl backdrop-blur-xl bg-background/80 dark:bg-neutral-900/80 border-border/70 shadow-xl gap-1.5 cursor-pointer hover:scale-105 transition-all shrink-0"
              title="Fit view to show all mapped media"
            >
              <LocateFixed className="size-3.5 text-primary shrink-0" />
              <span className="hidden sm:inline">View All</span>
            </Button>
          )}

          {/* Locate User Current GPS Button */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleLocateUser}
            disabled={locatingUser}
            className={`h-9 px-3 text-xs rounded-2xl backdrop-blur-xl bg-background/80 dark:bg-neutral-900/80 border-border/70 shadow-xl gap-1.5 cursor-pointer hover:scale-105 active:scale-95 touch-manipulation select-none transition-all shrink-0 ${
              userCoords ? "text-sky-500 border-sky-500/40 font-semibold ring-1 ring-sky-500/20" : ""
            }`}
            title="Center map on your current GPS location"
          >
            {locatingUser ? (
              <Loader2 className="size-3.5 text-sky-500 animate-spin shrink-0" />
            ) : (
              <Navigation className={`size-3.5 shrink-0 ${userCoords ? "fill-sky-500 text-sky-500" : "text-sky-500"}`} />
            )}
            <span className="hidden sm:inline">
              {locatingUser ? "Locating..." : userCoords ? "My Location" : "Locate Me"}
            </span>
          </Button>

          {/* Admin Untagged Photos Notification Pill */}
          {isAdmin && (
            <>
              {untaggedPhotos.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setUntaggedDialogOpen(true)}
                  className="h-9 px-3 text-xs rounded-2xl backdrop-blur-xl bg-amber-500/10 dark:bg-amber-500/20 border-amber-500/35 text-amber-700 dark:text-amber-300 shadow-xl gap-1.5 cursor-pointer hover:bg-amber-500/25 transition-all hover:scale-105 shrink-0"
                  title="Manage media missing GPS location coordinates"
                >
                  <AlertCircle className="size-3.5 text-amber-500 animate-bounce shrink-0" />
                  <span className="font-bold whitespace-nowrap">{untaggedPhotos.length} Untagged</span>
                </Button>
              ) : (
                <div className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-2xl backdrop-blur-xl bg-background/80 dark:bg-neutral-900/80 border border-emerald-500/30 text-emerald-500 text-xs font-semibold shadow-xl shrink-0">
                  <CheckCircle2 className="size-3.5 shrink-0" />
                  <span className="whitespace-nowrap">All Geotagged</span>
                </div>
              )}
            </>
          )}

          {/* Toggle Photos Drawer Button */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setIsSidebarOpen((prev) => {
                const next = !prev
                if (next && typeof window !== "undefined" && window.innerWidth < 640) {
                  setSelectedCluster(null)
                }
                return next
              })
            }}
            className="h-9 px-3 text-xs rounded-2xl backdrop-blur-xl bg-background/80 dark:bg-neutral-900/80 border-border/70 shadow-xl gap-1.5 cursor-pointer shrink-0"
          >
            <Filter className="size-3.5 shrink-0" />
            <span className="hidden sm:inline">{isSidebarOpen ? "Close Panel" : "Open Panel"}</span>
          </Button>
        </div>

        {/* Sub-Row Underneath Buttons (Active Filter Pill on Left, Mobile Google Maps Style Layer Switcher on Right) */}
        <div className="flex items-start justify-between gap-2 w-full pointer-events-none">
          {/* Left: Active Filter Indicator Pill (Quick Reset Shortcut) */}
          {hasActiveFilter && !isTimelineOpen ? (
            <div className="pointer-events-auto animate-in fade-in slide-in-from-top-1 duration-150">
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-2xl backdrop-blur-xl bg-background/90 dark:bg-neutral-900/90 border border-emerald-500/30 shadow-lg text-xs">
                <span className="size-2 rounded-full bg-emerald-500 animate-ping shrink-0" />
                <span className="text-muted-foreground text-[11px]">Filtered:</span>
                {selectedAlbum && (
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 text-[11px] truncate max-w-28 sm:max-w-40">
                    {selectedAlbum.name}
                  </span>
                )}
                {selectedAlbum && selectedYear !== "all" && <span className="text-muted-foreground text-[10px]">•</span>}
                {selectedYear !== "all" && (
                  <span className="font-bold text-primary text-[11px]">Year {selectedYear}</span>
                )}
                <span className="text-muted-foreground font-mono text-[10px]">({filteredPhotos.length})</span>
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="size-4 rounded-full bg-muted hover:bg-muted-foreground/20 flex items-center justify-center ml-0.5 text-muted-foreground hover:text-foreground cursor-pointer transition-colors shrink-0"
                  title="Reset all active filters"
                >
                  <X className="size-2.5" />
                </button>
              </div>
            </div>
          ) : (
            <div />
          )}

          {/* Right: Google Maps Style Circular Layer Switcher Button (Mobile Only, floats right below top buttons) */}
          <div ref={mobileLayerMenuRef} className="relative pointer-events-auto sm:hidden ml-auto shrink-0">
            <button
              type="button"
              onClick={() => {
                setIsLayerMenuOpen((prev) => !prev)
                setIsAlbumMenuOpen(false)
                setIsTimelineOpen(false)
              }}
              className={`size-11 rounded-full backdrop-blur-2xl border shadow-2xl flex items-center justify-center transition-all active:scale-90 cursor-pointer ${
                isLayerMenuOpen
                  ? "bg-primary text-primary-foreground border-primary ring-2 ring-primary/40 shadow-primary/30"
                  : "bg-neutral-900/90 text-white border-white/20 hover:bg-neutral-800 shadow-black/40"
              }`}
              title="Change map style / layers"
              aria-label="Change map style / layers"
            >
              <div className="relative flex items-center justify-center">
                <Layers className="size-5" />
                <span className="absolute -top-1.5 -right-1.5 text-[9px] font-black text-white leading-none">
                  +
                </span>
              </div>
            </button>

            {/* Mobile Layer Selector Popover (Opens Downward to the left) */}
            {isLayerMenuOpen && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="absolute top-13 right-0 z-50 w-72 p-2.5 rounded-3xl backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-border/80 shadow-2xl animate-in fade-in zoom-in-95 duration-150 space-y-1.5"
              >
                <div className="px-2 py-1 flex items-center justify-between border-b border-border/50 pb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Globe className="size-3.5 text-primary" />
                    <span>Map Styles & Layers</span>
                  </span>
                  <span className="text-[10px] text-muted-foreground font-medium">Google Maps</span>
                </div>

                <div className="space-y-1 pt-1">
                  {MAP_STYLE_OPTIONS.map((opt) => {
                    const isActive = opt.key === mapStyle
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => handleSelectMapStyle(opt.key)}
                        className={`w-full flex items-center justify-between p-2 rounded-2xl transition-all text-left cursor-pointer border ${
                          isActive
                            ? "bg-emerald-500/15 border-emerald-500/40 text-foreground ring-1 ring-emerald-500/30"
                            : "border-transparent hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="text-base shrink-0">{opt.icon}</span>
                          <div className="min-w-0">
                            <p className="font-bold text-xs leading-tight truncate">{opt.label}</p>
                            <p className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5">
                              {opt.subtitle}
                            </p>
                          </div>
                        </div>
                        {isActive && (
                          <div className="size-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 ml-1 shadow-xs">
                            <Check className="size-3 stroke-[3]" />
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Floating Timeline Scrubber Bar (Saran No. 3) */}
        {isTimelineOpen && (
          <div
            ref={timelineRef}
            className="pointer-events-auto w-full sm:w-[420px] md:w-[480px] z-25 backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-border/80 rounded-3xl p-3 sm:p-3.5 shadow-2xl animate-in fade-in slide-in-from-top-2 duration-200 space-y-2.5"
          >
            <div className="flex items-center justify-between border-b border-border/50 pb-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="size-6 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                  <Calendar className="size-3.5" />
                </div>
                <span className="text-xs font-bold text-foreground truncate">Timeline Scrubber</span>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/30 truncate">
                  {selectedYear === "all"
                    ? `All Years (${photos.length} items)`
                    : `${selectedYear} (${availableYears.counts.get(selectedYear) || 0} items)`}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {selectedYear !== "all" && (
                  <button
                    type="button"
                    onClick={() => setSelectedYear("all")}
                    className="text-[10px] font-semibold text-muted-foreground hover:text-foreground px-2 py-0.5 rounded-lg hover:bg-muted cursor-pointer transition-colors"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsTimelineOpen(false)}
                  className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
                  title="Close Timeline"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>

            {/* Interactive Range Slider */}
            {availableYears.years.length > 1 && (
              <div className="space-y-1 px-1">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground font-medium">
                  <span>{availableYears.minYear}</span>
                  <span className="font-bold text-primary">
                    {selectedYear === "all" ? "Showing All Years" : `Year ${selectedYear}`}
                  </span>
                  <span>{availableYears.maxYear}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={availableYears.years.length}
                  value={selectedYear === "all" ? 0 : availableYears.years.indexOf(selectedYear) + 1}
                  onChange={(e) => {
                    const val = Number(e.target.value)
                    if (val === 0) {
                      setSelectedYear("all")
                    } else {
                      setSelectedYear(availableYears.years[val - 1])
                    }
                  }}
                  className="w-full accent-primary cursor-pointer h-2 bg-muted rounded-lg"
                />
              </div>
            )}

            {/* Quick Year Selector Chips */}
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none py-0.5">
              <button
                type="button"
                onClick={() => setSelectedYear("all")}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold transition-all shrink-0 cursor-pointer ${
                  selectedYear === "all"
                    ? "bg-primary text-primary-foreground shadow-sm shadow-primary/25"
                    : "bg-muted/70 text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                All Years ({photos.length})
              </button>
              {availableYears.descYears.map((yr) => {
                const count = availableYears.counts.get(yr) || 0
                const isCurrent = selectedYear === yr
                return (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => setSelectedYear(yr)}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-bold transition-all shrink-0 cursor-pointer ${
                      isCurrent
                        ? "bg-primary text-primary-foreground shadow-sm shadow-primary/25"
                        : "bg-muted/70 text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    {yr} ({count})
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Non-intrusive Location Prompt Banner on Initial Map Visit */}
        {showLocationPrompt && !userCoords && (
          <div className="pointer-events-auto w-full sm:w-auto sm:max-w-md z-20 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="p-3.5 sm:p-4 rounded-3xl backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-sky-500/30 shadow-2xl flex items-start gap-3">
              <div className="size-9 rounded-2xl bg-sky-500/15 text-sky-500 flex items-center justify-center shrink-0 mt-0.5 shadow-sm border border-sky-500/20">
                <Navigation className="size-4.5 fill-sky-500" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border/60">
                    Interactive Map
                  </span>
                  <span className="text-[10px] text-muted-foreground font-medium flex items-center gap-1">
                    <ShieldCheck className="size-3 text-emerald-500 stroke-[1.5]" /> Private
                  </span>
                </div>
                <p className="text-xs font-medium text-foreground leading-snug">
                  Allow location access to find nearby photos
                </p>
                <p className="text-[11px] text-muted-foreground leading-relaxed mt-1">
                  Your location stays in your browser to show nearby photos and distances. It is never stored or shared.
                </p>
                <div className="flex items-center gap-2 mt-2.5">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleEnableLocationFromPrompt}
                    disabled={locatingUser}
                    className="h-7.5 px-3 text-[11px] font-semibold rounded-xl bg-sky-500 hover:bg-sky-600 text-white shadow-md shadow-sky-500/20 transition-all hover:scale-[1.02] active:scale-[0.98] cursor-pointer"
                  >
                    {locatingUser ? (
                      <>
                        <Loader2 className="size-3 animate-spin mr-1.5" />
                        <span>Locating...</span>
                      </>
                    ) : (
                      <>
                        <Navigation className="size-3 fill-white mr-1.5" />
                        <span>Enable Location</span>
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleDismissLocationPrompt}
                    className="h-7.5 px-2.5 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer rounded-xl"
                  >
                    Maybe Later
                  </Button>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDismissLocationPrompt}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg cursor-pointer transition-colors hover:bg-foreground/5"
                title="Dismiss notification"
                aria-label="Dismiss notification"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Floating Photo Preview Card (When a marker/spot is clicked) */}
      {selectedCluster && currentPhoto && (
        <div
          ref={spotCardRef}
          className="absolute z-20 overflow-hidden overflow-x-hidden backdrop-blur-2xl bg-background/90 dark:bg-neutral-900/90 border border-border/80 shadow-2xl transition-all floating-polaroid-card
            bottom-4 inset-x-3 mx-auto max-w-sm w-auto rounded-3xl
            sm:bottom-auto sm:top-20 sm:right-4 sm:left-auto sm:mx-0 sm:w-80 sm:max-w-none
            max-h-[calc(100dvh-7.5rem)] flex flex-col"
        >
          {/* Main Photo Image with Instant ThumbHash Blur and Eager Thumbnail Loading */}
          {(() => {
            const previewSrc = currentPhoto.thumbnail || currentPhoto.preview || ""
            const placeholder = getThumbHashUrl(currentPhoto.thumbHash)
            const spotKey = `${selectedCluster.latitude.toFixed(5)}_${selectedCluster.longitude.toFixed(5)}`
            const activeCoverId = spotCovers[spotKey] || spotCovers[selectedCluster.id] || selectedCluster.photos[0]?.photoId
            const isCoverPhoto = currentPhoto.photoId === activeCoverId

            return (
              <div
                className="relative aspect-4/3 w-full bg-neutral-950 overflow-hidden group cursor-pointer select-none touch-pan-y"
                onPointerDown={handlePhotoPointerDown}
                onPointerMove={handlePhotoPointerMove}
                onPointerUp={handlePhotoPointerUp}
                onPointerCancel={handlePhotoPointerUp}
                onClick={(e) => {
                  if (isHorizontalSwipeRef.current) {
                    e.stopPropagation()
                    return
                  }
                  handleOpenPhotoViewer(selectedCluster.photos, activePhotoIndex)
                }}
                title="Click to open full viewer, or swipe left/right to browse media"
              >
                <div
                  className="absolute inset-0 h-full w-full"
                  style={{
                    transform: `translateX(${swipeOffset}px)`,
                    transition: isSwiping ? "none" : "transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)",
                  }}
                >
                  {placeholder && (
                    <img
                      src={placeholder}
                      alt=""
                      className="absolute inset-0 h-full w-full object-cover blur-sm scale-110"
                      aria-hidden
                    />
                  )}
                  {previewSrc ? (
                    <img
                      src={previewSrc}
                      alt={currentPhoto.name}
                      loading="eager"
                      decoding="async"
                      onError={(e) => {
                        const el = e.currentTarget
                        if (el.src && !el.src.includes('/media/')) {
                          el.src = toProxyMediaUrl(el.src)
                        }
                      }}
                      className="absolute inset-0 h-full w-full object-cover transition-all duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                      <ImageIcon className="size-10 opacity-40" />
                    </div>
                  )}
                </div>

                {/* Swipe Guidance Hint (for mobile users when spot has > 1 photo) */}
                {selectedCluster.photos.length > 1 && (
                  <div className="absolute bottom-2.5 inset-x-0 flex justify-center pointer-events-none sm:hidden z-10">
                    <span className="text-[10px] text-white/80 bg-black/60 px-2.5 py-0.5 rounded-full backdrop-blur-xs font-medium border border-white/10 shadow-xs">
                      Swipe ‹ › to browse
                    </span>
                  </div>
                )}

                {/* Center Play Button Overlay for Video */}
                {isCurrentVideo && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
                    <div className="flex size-13 sm:size-14 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md border border-white/25 shadow-2xl transition-transform group-hover:scale-110">
                      <Play className="size-6 fill-current ml-0.5 text-white" />
                    </div>
                  </div>
                )}

                {/* Video Duration / Type Badge on Preview */}
                {isCurrentVideo && (
                  <div className="absolute bottom-2.5 right-2.5 z-10 flex items-center gap-1 rounded-full bg-black/75 text-white backdrop-blur-md px-2 py-0.5 text-[10px] font-bold shadow-md border border-white/20 pointer-events-none">
                    <Play className="size-2.5 fill-current text-emerald-400" />
                    <span>{currentVideoDuration || "Video"}</span>
                  </div>
                )}

                {/* Unified Top Floating Header (Prevents button collisions) */}
                <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between gap-1.5 z-20 pointer-events-none">
                  {/* Left: Cluster Multi-Photo Badge */}
                  {selectedCluster.photos.length > 1 ? (
                    <div className="pointer-events-auto px-2.5 py-1 rounded-full bg-emerald-500/90 text-white text-[11px] font-bold shadow-lg backdrop-blur-md flex items-center gap-1.5 min-w-0 max-w-[58%] border border-white/10">
                      <Images className="size-3 shrink-0" />
                      <span className="truncate">
                        {activePhotoIndex + 1} / {selectedCluster.photos.length}
                        <span className="hidden xs:inline ml-1">Items</span>
                      </span>
                    </div>
                  ) : <div />}

                  {/* Right: Actions (Set as Cover + Close Button) */}
                  <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
                    {isAdmin && selectedCluster.photos.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleSetSpotCover(selectedCluster, currentPhoto)
                        }}
                        className={`px-2.5 py-1 rounded-full backdrop-blur-md text-[11px] font-bold shadow-lg transition-all cursor-pointer flex items-center gap-1 shrink-0 ${
                          isCoverPhoto
                            ? "bg-amber-500 text-black ring-2 ring-amber-300 shadow-amber-500/40"
                            : "bg-black/60 text-white hover:bg-black/80 hover:text-amber-300 border border-white/15"
                        }`}
                        title={
                          isCoverPhoto
                            ? "This media is the active pin cover"
                            : "Set this media as the map pin cover"
                        }
                      >
                        <Sparkles className={`size-3 shrink-0 ${isCoverPhoto ? "fill-current text-black" : "text-amber-300"}`} />
                        <span className="whitespace-nowrap">{isCoverPhoto ? "Cover" : "Set Cover"}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelectedCluster(null)
                      }}
                      className="p-1.5 rounded-full bg-black/60 text-white hover:bg-black/80 backdrop-blur-md transition-colors cursor-pointer border border-white/15 shrink-0"
                      title="Close Preview"
                      aria-label="Close Preview"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                </div>

                {/* Left/Right Arrows if multiple photos in cluster */}
                {selectedCluster.photos.length > 1 && (
                  <div className="absolute inset-y-0 inset-x-2 flex items-center justify-between pointer-events-none">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        handlePrevPhoto()
                      }}
                      className="pointer-events-auto p-1.5 rounded-full bg-black/50 text-white hover:bg-black/80 backdrop-blur-md transition-all cursor-pointer hover:scale-110"
                      title="Previous Media"
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleNextPhoto()
                      }}
                      className="pointer-events-auto p-1.5 rounded-full bg-black/50 text-white hover:bg-black/80 backdrop-blur-md transition-all cursor-pointer hover:scale-110"
                      title="Next Media"
                    >
                      <ChevronRight className="size-4" />
                    </button>
                  </div>
                )}
              </div>
            )
          })()}

          {/* Group Photo Strip (Horizontal miniature selector) */}
          {selectedCluster.photos.length > 1 && (
            <div
              ref={thumbnailStripRef}
              className="flex items-center gap-1.5 px-3 py-2 bg-muted/40 border-b border-border/50 overflow-x-auto scrollbar-none scroll-smooth"
            >
              {(() => {
                const spotKey = `${selectedCluster.latitude.toFixed(5)}_${selectedCluster.longitude.toFixed(5)}`
                const activeCoverId = spotCovers[spotKey] || spotCovers[selectedCluster.id] || selectedCluster.photos[0]?.photoId

                return selectedCluster.photos.map((p, idx) => {
                  const thumb = p.thumbnail || p.preview || ""
                  const ph = getThumbHashUrl(p.thumbHash)
                  const isCover = p.photoId === activeCoverId
                  const isItemVideo = Boolean(
                    p.type?.startsWith("video/") ||
                    p.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
                  )

                  return (
                    <button
                      key={p.photoId}
                      onClick={() => setActivePhotoIndex(idx)}
                      className={`relative shrink-0 w-9 h-9 rounded-lg overflow-hidden border-2 transition-all cursor-pointer bg-neutral-900 ${
                        activePhotoIndex === idx
                          ? "border-emerald-500 scale-105 ring-1 ring-emerald-400"
                          : isCover
                          ? "border-amber-400/80 opacity-90 hover:opacity-100"
                          : "border-transparent opacity-60 hover:opacity-100"
                      }`}
                      title={isCover ? `Pin Cover: ${p.name}` : p.name}
                    >
                      {ph && (
                        <img
                          src={ph}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover blur-xs scale-110"
                          aria-hidden
                        />
                      )}
                      {thumb && (
                        <img
                          src={thumb}
                          alt={p.name}
                          loading="lazy"
                          decoding="async"
                          onError={(e) => {
                            const el = e.currentTarget
                            if (el.src && !el.src.includes('/media/')) {
                              el.src = toProxyMediaUrl(el.src)
                            }
                          }}
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      )}
                      {isCover && (
                        <div className="absolute top-0.5 right-0.5 size-3 rounded-full bg-amber-500 text-black flex items-center justify-center text-[7px] font-black shadow-xs pointer-events-none z-10">
                          ★
                        </div>
                      )}
                      {/* Video Indicator on Thumbnail */}
                      {isItemVideo && (
                        <div className="absolute bottom-0.5 right-0.5 size-3.5 rounded bg-black/85 backdrop-blur-xs flex items-center justify-center text-white pointer-events-none shadow-xs border border-white/20 z-10">
                          <Play className="size-2 fill-current text-white ml-0.5" />
                        </div>
                      )}
                    </button>
                  )
                })
              })()}
            </div>
          )}

          <div className="p-4 space-y-2.5">
            <div>
              <div className="flex items-center gap-1.5 min-w-0">
                <h3 className="font-bold text-sm text-foreground truncate flex-1" title={currentPhoto.name}>
                  {currentPhoto.name}
                </h3>
                {isCurrentVideo && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold border border-emerald-500/30 flex items-center gap-0.5">
                    <Play className="size-2.5 fill-current" />
                    <span>VIDEO</span>
                  </span>
                )}
              </div>
              {currentPhoto.takenTime && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
                  <Calendar className="size-3 text-primary" />
                  <span>{formatRelativeTime(currentPhoto.takenTime, locale)}</span>
                </div>
              )}

              {/* Clickable Album Badges (Direct navigation to album) */}
              {currentPhoto.albums && currentPhoto.albums.length > 0 && (
                <div className="flex items-center gap-1 flex-wrap mt-1">
                  <span className="text-[10px] text-muted-foreground font-medium flex items-center gap-0.5">
                    <FolderArchive className="size-3 text-emerald-500 shrink-0" />
                  </span>
                  {currentPhoto.albums.map((alb) => (
                    <Link
                      key={alb.albumId}
                      href={`/albums/${alb.albumId}`}
                      onClick={(e) => e.stopPropagation()}
                      className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/20 border border-emerald-500/25 transition-colors cursor-pointer"
                      title={`Open album "${alb.name}"`}
                    >
                      {alb.name}
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Coordinates & Location Badge */}
            <div className="flex items-center justify-between p-2 rounded-xl bg-muted/40 border border-border/50 text-[11px]">
              <div className="flex items-center gap-1.5 text-muted-foreground font-mono truncate tabular-nums">
                <Compass className="size-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <span>
                  {selectedCluster.latitude?.toFixed(4)}°, {selectedCluster.longitude?.toFixed(4)}°
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setEditSpotDialogOpen(true)
                    }}
                    className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 hover:underline flex items-center gap-1 cursor-pointer"
                    title="Edit location coordinates for all media in this pin"
                  >
                    <MapPin className="size-3" aria-hidden="true" />
                    <span>Edit ({selectedCluster.photos.length})</span>
                  </button>
                ) : (
                  <span className="text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                    GPS EXIF
                  </span>
                )}
              </div>
            </div>

            {/* Live Distance Perspective from Current User Location */}
            {userCoords && (
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-600 dark:text-sky-400 text-xs font-medium">
                <Navigation className="size-3 text-sky-500 shrink-0" />
                <span className="truncate">
                  {formatDistance(
                    calculateDistance(
                      userCoords.latitude,
                      userCoords.longitude,
                      selectedCluster.latitude,
                      selectedCluster.longitude
                    )
                  )}{" "}
                  from your location
                </span>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center gap-1.5 pt-1 w-full min-w-0 flex-wrap">
              {isAdmin && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation()
                    setEditSpotDialogOpen(true)
                  }}
                  className="h-8.5 px-2.5 text-xs rounded-xl gap-1.5 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer shrink-0"
                  title="Edit GPS location for all media in this pin"
                >
                  <MapPin className="size-3 text-emerald-500" />
                  <span>Edit Spot</span>
                </Button>
              )}
              {/* 360° Google Street View (Saran No. 6) */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(
                    getStreetViewUrl(selectedCluster.latitude, selectedCluster.longitude),
                    "_blank",
                    "noopener,noreferrer"
                  )
                }
                className="h-8.5 px-2.5 text-xs rounded-xl gap-1.5 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer shadow-xs shrink-0"
                title="Open Google Street View 360° panorama"
              >
                <Compass className="size-3.5 text-amber-500" />
                <span>360° View</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open(
                    getDirectionsUrl(selectedCluster.latitude, selectedCluster.longitude),
                    "_blank",
                    "noopener,noreferrer"
                  )
                }
                className="h-8.5 px-2.5 text-xs rounded-xl gap-1.5 border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 cursor-pointer shadow-xs shrink-0"
                title="Open Google Maps navigation directions to this spot"
              >
                <Navigation className="size-3.5 text-sky-500" />
                <span>Directions</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  mapInstanceRef.current?.flyTo(
                    [selectedCluster.latitude, selectedCluster.longitude],
                    17,
                    { duration: 1 }
                  )
                }
                className="h-8.5 px-2.5 text-xs rounded-xl gap-1.5 shrink-0"
                title="Focus Camera"
              >
                <Expand className="size-3.5" />
                <span>Focus</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Floating Horizontal Carousel Drawer */}
      {isSidebarOpen && (
        <div className="absolute bottom-4 left-4 right-4 z-10 max-h-52 rounded-3xl backdrop-blur-2xl bg-background/85 dark:bg-neutral-900/85 border border-border/70 p-3 shadow-2xl animate-in slide-in-from-bottom duration-300">
          <div className="flex items-center justify-between pb-2 px-1">
            <div className="flex items-center gap-2">
              {/* Tab Selector: Spots List vs Photos vs Untagged */}
              <button
                type="button"
                onClick={() => setDrawerTab("spots")}
                className={`flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-xl transition-all cursor-pointer ${
                  drawerTab === "spots"
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <MapPin className="size-3.5 text-emerald-500" />
                <span>Spots List ({geoSpots.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawerTab("map")}
                className={`flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-xl transition-all cursor-pointer ${
                  drawerTab === "map"
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Sparkles className="size-3.5 text-emerald-500" />
                <span>All Photos ({filteredPhotos.length})</span>
              </button>

              {isAdmin && untaggedPhotos.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDrawerTab("untagged")}
                  className={`flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-xl transition-all cursor-pointer ${
                    drawerTab === "untagged"
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <AlertCircle className="size-3.5 text-amber-500" />
                  <span>Untagged ({untaggedPhotos.length})</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setAllSpotsDialogOpen(true)}
                  className="text-xs text-emerald-600 dark:text-emerald-400 hover:underline font-semibold cursor-pointer hidden sm:inline"
                >
                  Manage All ({geoSpots.length} Spots)
                </button>
              )}
              <button
                onClick={() => setIsSidebarOpen(false)}
                className="text-muted-foreground hover:text-foreground text-xs cursor-pointer p-1"
                title="Close Panel"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>

          {/* TAB 1: Spots List (Grouped Physical Locations) */}
          {drawerTab === "spots" && (
            <>
              {geoSpots.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  No media spots found for the selected filter.
                </div>
              ) : (
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1 scrollbar-thin scrollbar-thumb-muted scrollbar-track-transparent">
                  {geoSpots.map((spot) => {
                    const isSelected = selectedCluster?.id === spot.id
                    const topPhoto = spot.photos[0]
                    const thumb = topPhoto?.thumbnail || topPhoto?.preview || ""
                    const ph = getThumbHashUrl(topPhoto?.thumbHash)
                    const isTopVideo = Boolean(
                      topPhoto?.type?.startsWith("video/") ||
                      topPhoto?.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
                    )

                    return (
                      <div
                        key={spot.id}
                        onClick={() => {
                          if (typeof window !== "undefined" && window.innerWidth < 640) {
                            setIsSidebarOpen(false)
                          }
                          setSelectedCluster(spot)
                          setActivePhotoIndex(0)
                          mapInstanceRef.current?.flyTo([spot.latitude, spot.longitude], 17, {
                            duration: 1.4,
                            easeLinearity: 0.25,
                          })
                        }}
                        className={`group relative shrink-0 w-28 h-28 rounded-2xl overflow-hidden cursor-pointer border-2 transition-all duration-200 hover:scale-105 active:scale-95 bg-neutral-900 flex flex-col justify-between p-1.5 ${
                          isSelected
                            ? "border-emerald-500 ring-2 ring-emerald-500/50 shadow-lg"
                            : "border-border/60 hover:border-emerald-500/50"
                        }`}
                      >
                        {ph && (
                          <img
                            src={ph}
                            alt=""
                            className="absolute inset-0 h-full w-full object-cover blur-xs scale-110"
                            aria-hidden
                          />
                        )}
                        {thumb && (
                          <img
                            src={thumb}
                            alt={topPhoto?.name || ""}
                            loading="lazy"
                            decoding="async"
                            onError={(e) => {
                              const el = e.currentTarget
                              if (el.src && !el.src.includes('/media/')) {
                                el.src = toProxyMediaUrl(el.src)
                              }
                            }}
                            className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-110"
                          />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />

                        {/* Top Badge: Photo count in spot */}
                        <div className="relative z-10 flex items-center justify-between">
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500 text-white shadow-md flex items-center gap-0.5">
                            <MapPin className="size-2.5" />
                            <span>{spot.photos.length} Items</span>
                          </span>
                          <div className="flex items-center gap-1">
                            {/* 360 Street View shortcut icon */}
                            <a
                              href={getStreetViewUrl(spot.latitude, spot.longitude)}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="p-1 rounded-md bg-black/60 hover:bg-amber-600 text-white transition-colors flex items-center justify-center"
                              title="Open Google Street View 360° panorama"
                            >
                              <Compass className="size-3 text-amber-400" />
                            </a>
                            {isTopVideo && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-black/75 text-white shadow-md flex items-center gap-0.5 border border-white/20">
                                <Play className="size-2 fill-current text-emerald-400" />
                                <span>Video</span>
                              </span>
                            )}
                            {isAdmin && !isTopVideo && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setSpotToEdit(spot)
                                }}
                                className="p-1 rounded-md bg-black/60 hover:bg-emerald-600 text-white transition-colors"
                                title="Edit location for this spot"
                              >
                                <MapPin className="size-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Bottom Label: Coordinates & Photo Name */}
                        <div className="relative z-10 space-y-0.5">
                          <p className="text-[10px] font-bold text-white truncate leading-tight">
                            {topPhoto?.name}
                          </p>
                          <p className="text-[9px] text-white/80 font-mono truncate">
                            {spot.latitude.toFixed(4)}°, {spot.longitude.toFixed(4)}°
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}

          {/* TAB 2: All Photos List */}
          {drawerTab === "map" && (
            <>
              {filteredPhotos.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  No media items match the selected filter.
                </div>
              ) : (
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1 scrollbar-thin scrollbar-thumb-muted scrollbar-track-transparent">
                  {filteredPhotos.map((photo) => {
                    const isSelected = currentPhoto?.photoId === photo.photoId
                    const thumb = photo.thumbnail || photo.preview || ""
                    const ph = getThumbHashUrl(photo.thumbHash)
                    const isPhotoVideo = Boolean(
                      photo.type?.startsWith("video/") ||
                      photo.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
                    )

                    return (
                      <div
                        key={photo.photoId}
                        onClick={() => {
                          if (typeof window !== "undefined" && window.innerWidth < 640) {
                            setIsSidebarOpen(false)
                          }
                          handleFlyToPhoto(photo)
                        }}
                        className={`group relative shrink-0 w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden cursor-pointer border-2 transition-all duration-200 hover:scale-105 active:scale-95 bg-neutral-900 ${
                          isSelected
                            ? "border-emerald-500 ring-2 ring-emerald-500/50 shadow-lg"
                            : "border-border/60 hover:border-foreground/50"
                        }`}
                      >
                        {ph && (
                          <img
                            src={ph}
                            alt=""
                            className="absolute inset-0 h-full w-full object-cover blur-xs scale-110"
                            aria-hidden
                          />
                        )}
                        {thumb && (
                          <img
                            src={thumb}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            onError={(e) => {
                              const el = e.currentTarget
                              if (el.src && !el.src.includes('/media/')) {
                                el.src = toProxyMediaUrl(el.src)
                              }
                            }}
                            className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-110 select-none"
                          />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-80 group-hover:opacity-100 transition-opacity" />
                        {isPhotoVideo && (
                          <div className="absolute top-1.5 right-1.5 size-4 rounded-md bg-black/80 backdrop-blur-xs flex items-center justify-center text-white pointer-events-none shadow-xs border border-white/20 z-10">
                            <Play className="size-2.5 fill-current text-white ml-0.5" />
                          </div>
                        )}
                        <div className="absolute bottom-1.5 left-1.5 right-1.5">
                          <p className="text-[10px] font-semibold text-white truncate leading-tight">
                            {photo.name}
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}

          {/* TAB 3: Untagged Photos Carousel */}
          {drawerTab === "untagged" && (
            <div className="flex items-center gap-2.5 overflow-x-auto pb-1 scrollbar-thin scrollbar-thumb-muted scrollbar-track-transparent">
              {untaggedPhotos.map((photo) => {
                const thumb = photo.thumbnail || photo.preview || ""
                const ph = getThumbHashUrl(photo.thumbHash)
                const isPhotoVideo = Boolean(
                  photo.type?.startsWith("video/") ||
                  photo.name?.toLowerCase().match(/\.(mp4|mov|webm|avi|mkv)$/)
                )

                return (
                  <div
                    key={photo.photoId}
                    className="group relative shrink-0 w-28 h-28 rounded-2xl overflow-hidden border border-amber-500/30 bg-neutral-900 shadow-md flex flex-col justify-between p-1.5"
                  >
                    {ph && (
                      <img
                        src={ph}
                        alt=""
                        className="absolute inset-0 h-full w-full object-cover blur-xs scale-110 opacity-75"
                        aria-hidden
                      />
                    )}
                    {thumb && (
                      <img
                        src={thumb}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          const el = e.currentTarget
                          if (el.src && !el.src.includes('/media/')) {
                            el.src = toProxyMediaUrl(el.src)
                          }
                        }}
                        className="absolute inset-0 h-full w-full object-cover opacity-75 group-hover:opacity-100 transition-opacity select-none"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                    <div className="relative z-10 flex items-center justify-between">
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500 text-black">
                        No GPS
                      </span>
                      {isPhotoVideo && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-black/75 text-white flex items-center gap-0.5 border border-white/20">
                          <Play className="size-2 fill-current text-emerald-400" />
                          <span>Video</span>
                        </span>
                      )}
                    </div>
                    <div className="relative z-10 space-y-1">
                      <p className="text-[10px] font-semibold text-white truncate leading-tight">
                        {photo.name}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setSingleGeotagPhotoId(photo.photoId)}
                        className="w-full h-6 text-[10px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold p-0 shadow-md cursor-pointer"
                      >
                        + Set Location
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Desktop Google Maps Style / Layer Switcher (Bottom-Left Corner) */}
      <div
        ref={layerMenuRef}
        className={`hidden sm:block absolute left-5 z-20 transition-all duration-300 pointer-events-auto ${
          isSidebarOpen ? "bottom-58" : "bottom-5"
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setIsLayerMenuOpen((prev) => !prev)
            setIsAlbumMenuOpen(false)
            setIsTimelineOpen(false)
          }}
          className={`h-11 px-3.5 rounded-2xl backdrop-blur-2xl border shadow-2xl flex items-center gap-2.5 cursor-pointer transition-all hover:scale-105 active:scale-95 group ${
            isLayerMenuOpen
              ? "bg-primary text-primary-foreground border-primary ring-2 ring-primary/40 shadow-primary/30"
              : "bg-background/90 dark:bg-neutral-900/90 border-border/80 text-foreground hover:bg-background"
          }`}
          title="Switch map layer (Google Streets, Satellite, Terrain, Dark Mode)"
        >
          <div className="size-6 rounded-xl bg-emerald-500/15 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
            <Layers className="size-4" />
          </div>
          <div className="flex flex-col text-left">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground leading-none">
              Layers
            </span>
            <span className="text-xs font-bold leading-tight mt-0.5 truncate max-w-28">
              {currentMapStyleOption.label}
            </span>
          </div>
        </button>

        {/* Desktop Layer Selector Popover (Opens Upward) */}
        {isLayerMenuOpen && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-full mb-2.5 left-0 z-50 w-72 p-2.5 rounded-3xl backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-border/80 shadow-2xl animate-in fade-in slide-in-from-bottom-2 duration-150 space-y-1.5"
          >
            <div className="px-2 py-1 flex items-center justify-between border-b border-border/50 pb-2">
              <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <Globe className="size-3.5 text-primary" />
                <span>Map Styles & Layers</span>
              </span>
              <span className="text-[10px] text-muted-foreground font-medium">Google Maps</span>
            </div>

            <div className="space-y-1 pt-1">
              {MAP_STYLE_OPTIONS.map((opt) => {
                const isActive = opt.key === mapStyle
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSelectMapStyle(opt.key)}
                    className={`w-full flex items-center justify-between p-2 rounded-2xl transition-all text-left cursor-pointer border ${
                      isActive
                        ? "bg-emerald-500/15 border-emerald-500/40 text-foreground ring-1 ring-emerald-500/30"
                        : "border-transparent hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-base shrink-0">{opt.icon}</span>
                      <div className="min-w-0">
                        <p className="font-bold text-xs leading-tight truncate">{opt.label}</p>
                        <p className="text-[10px] text-muted-foreground truncate leading-tight mt-0.5">
                          {opt.subtitle}
                        </p>
                      </div>
                    </div>
                    {isActive && (
                      <div className="size-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 ml-1 shadow-xs">
                        <Check className="size-3 stroke-[3]" />
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Admin All Spots Management Dialog */}
      {isAdmin && (
        <AllSpotsDialog
          open={allSpotsDialogOpen}
          onOpenChange={setAllSpotsDialogOpen}
          spots={geoSpots}
          spotCovers={spotCovers}
          onSelectSpot={(spot) => {
            setSelectedCluster(spot)
            setActivePhotoIndex(0)
            mapInstanceRef.current?.flyTo([spot.latitude, spot.longitude], 17, {
              duration: 1.4,
              easeLinearity: 0.25,
            })
          }}
          onEditSpot={(spot) => {
            setSpotToEdit(spot)
            setAllSpotsDialogOpen(false)
          }}
          onSetSpotCover={handleSetSpotCover}
          onOpenViewer={(photoList, startIdx) => {
            handleOpenPhotoViewer(photoList, startIdx)
          }}
        />
      )}

      {/* Admin Untagged Photos Management Dialog */}
      {isAdmin && (
        <UntaggedPhotosDialog
          open={untaggedDialogOpen}
          onOpenChange={setUntaggedDialogOpen}
          untaggedPhotos={untaggedPhotos}
          onGeotagSuccess={handleGeotagSuccess}
        />
      )}

      {/* Single Geotag Direct Dialog from Bottom Drawer */}
      {singleGeotagPhotoId && (() => {
        const targetPhoto =
          untaggedPhotos.find((p) => p.photoId === singleGeotagPhotoId) ??
          photos.find((p) => p.photoId === singleGeotagPhotoId)
        return (
          <PhotoBatchEditDialog
            open={Boolean(singleGeotagPhotoId)}
            onOpenChange={(next) => {
              if (!next) setSingleGeotagPhotoId(null)
            }}
            photoIds={[singleGeotagPhotoId]}
            initialName={targetPhoto?.name}
            initialTakenTime={targetPhoto?.takenTime}
            onSuccess={(ids, changes) => {
              handleGeotagSuccess(ids, changes)
              setSingleGeotagPhotoId(null)
            }}
          />
        )
      })()}

      {/* Admin Direct Spot Edit Dialog from All Spots List */}
      {isAdmin && spotToEdit && (
        <PhotoBatchEditDialog
          open={Boolean(spotToEdit)}
          onOpenChange={(next) => {
            if (!next) setSpotToEdit(null)
          }}
          photoIds={spotToEdit.photos.map((p) => p.photoId)}
          initialLatitude={spotToEdit.latitude}
          initialLongitude={spotToEdit.longitude}
          defaultLocationMode="set"
          onSuccess={(ids, changes) => {
            // Update all affected photos in photos state
            setPhotos((prev) =>
              prev.map((p) => (ids.includes(p.photoId) ? { ...p, ...changes } : p))
            )

            // If new coordinates are provided, fly to the new location and update selectedCluster
            if (
              typeof changes.latitude === "number" &&
              typeof changes.longitude === "number" &&
              !isNaN(changes.latitude) &&
              !isNaN(changes.longitude)
            ) {
              const newLat = changes.latitude
              const newLon = changes.longitude

              setSelectedCluster((prev) =>
                prev && ids.some((id) => prev.photos.some((p) => p.photoId === id))
                  ? {
                      ...prev,
                      latitude: newLat,
                      longitude: newLon,
                      photos: prev.photos.map((p) =>
                        ids.includes(p.photoId) ? { ...p, ...changes } : p
                      ),
                    }
                  : prev
              )

              mapInstanceRef.current?.flyTo([newLat, newLon], 16, {
                duration: 1.2,
              })
            }
            setSpotToEdit(null)
          }}
        />
      )}

      {/* Loading Overlay */}
      {loading && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-background/85 gap-3">
          <Loader2 className="size-8 animate-spin text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          <p className="text-sm font-semibold text-foreground">Loading map locations...</p>
        </div>
      )}

      {/* Error State when map locations fail to load */}
      {!loading && loadError && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 w-96 max-w-[calc(100vw-2rem)] p-6 rounded-2xl bg-background border border-destructive/40 shadow-lg text-center space-y-3">
          <div className="size-12 rounded-2xl bg-destructive/10 text-destructive flex items-center justify-center mx-auto">
            <AlertCircle className="size-6" aria-hidden="true" />
          </div>
          <h3 className="font-semibold text-base text-foreground">{loadError}</h3>
          <p className="text-xs text-muted-foreground">
            Check your connection and try loading location data again.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="rounded-xl mt-2 text-xs min-h-10 sm:min-h-8 cursor-pointer"
          >
            Retry
          </Button>
        </div>
      )}

      {/* Empty State when no photos have GPS coordinates */}
      {!loading && !loadError && photos.length === 0 && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 w-96 max-w-[calc(100vw-2rem)] p-6 rounded-3xl backdrop-blur-2xl bg-background/95 dark:bg-neutral-900/95 border border-border/80 shadow-2xl text-center space-y-3">
          <div className="size-12 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center mx-auto">
            <MapPin className="size-6" />
          </div>
          <h3 className="font-bold text-base text-foreground">No Geotagged Media Yet</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Your uploaded photos and videos do not contain GPS location metadata yet. You can add coordinates to your media using the button below.
          </p>
          {isAdmin && untaggedPhotos.length > 0 ? (
            <Button
              type="button"
              size="sm"
              onClick={() => setUntaggedDialogOpen(true)}
              className="rounded-xl mt-2 text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
            >
              Manage {untaggedPhotos.length} Untagged Media
            </Button>
          ) : (
            <Button asChild size="sm" className="rounded-xl mt-2 text-xs">
              <Link href="/photos">Back to Gallery</Link>
            </Button>
          )}
        </div>
      )}

      {/* Fullscreen PhotoViewer Lightbox Modal directly on Map */}
      {viewerOpen && viewerPhotos.length > 0 && (
        <PhotoViewer
          open={viewerOpen}
          index={viewerIndex}
          photos={viewerPhotos}
          onBack={() => setViewerOpen(false)}
          onBrowserBack={() => setViewerOpen(false)}
          onPhotoUpdate={(updated) => {
            handleGeotagSuccess([updated.photoId], updated)
            setViewerPhotos((prev) =>
              prev.map((p) => (p.photoId === updated.photoId ? { ...p, ...updated } : p))
            )
          }}
        />
      )}

      {/* Admin Edit Spot Location Dialog for all photos in the selected pin */}
      {isAdmin && selectedCluster && (
        <PhotoBatchEditDialog
          open={editSpotDialogOpen}
          onOpenChange={setEditSpotDialogOpen}
          photoIds={selectedCluster.photos.map((p) => p.photoId)}
          initialLatitude={selectedCluster.latitude}
          initialLongitude={selectedCluster.longitude}
          defaultLocationMode="set"
          onSuccess={(ids, changes) => {
            // Update all affected photos in photos state
            setPhotos((prev) =>
              prev.map((p) => (ids.includes(p.photoId) ? { ...p, ...changes } : p))
            )

            // If new coordinates are provided, fly to the new location and update selectedCluster
            if (
              typeof changes.latitude === "number" &&
              typeof changes.longitude === "number" &&
              !isNaN(changes.latitude) &&
              !isNaN(changes.longitude)
            ) {
              const newLat = changes.latitude
              const newLon = changes.longitude

              setSelectedCluster((prev) =>
                prev
                  ? {
                      ...prev,
                      latitude: newLat,
                      longitude: newLon,
                      photos: prev.photos.map((p) =>
                        ids.includes(p.photoId) ? { ...p, ...changes } : p
                      ),
                    }
                  : null
              )

              mapInstanceRef.current?.flyTo([newLat, newLon], 16, {
                duration: 1.2,
              })
            }
            setEditSpotDialogOpen(false)
          }}
        />
      )}
      {/* Location Permission Device Troubleshooting Guide */}
      <LocationPermissionGuideDialog
        open={locationGuideOpen}
        onOpenChange={setLocationGuideOpen}
        onRequestLocation={async () => {
          const loc = await requestUserLocation(true)
          if (loc && mapInstanceRef.current) {
            mapInstanceRef.current.flyTo([loc.latitude, loc.longitude], 15, { duration: 1.2 })
          }
        }}
        guide={unblockGuide}
      />
    </div>
  )
}
